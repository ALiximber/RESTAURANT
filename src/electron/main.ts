import { app, BrowserWindow, dialog, ipcMain, session, powerMonitor } from 'electron';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Connection } from '../infrastructure/database/connection';
import { openAppDatabase } from '../infrastructure/database/open-app-database';
import { loadMigrations } from '../infrastructure/database/database';
import { FoundationService } from '../application/foundation-service';
import { IPC } from '../shared/contracts';
import { isTrustedSender, safeAsyncResult } from './security';
import { AuthService } from '../application/auth-service';
import { LocalApi } from '../application/local-api';
import { OperationGate } from '../application/operation-gate';
import { startPrinting,printerDevices } from './printing';
import { createUpdates } from './updates';

app.setName('MesaCloud Local');
const testProfile = process.argv.find(argument => argument.startsWith('--mesacloud-test-profile='))?.split('=').slice(1).join('=');
// Test tooling supplies a dedicated profile; never delete or migrate the production profile in tests.
if (testProfile) app.setPath('userData', resolve(testProfile));
else if (!app.isPackaged) app.setPath('userData', join(app.getPath('appData'), 'MesaCloud Local Development'));
else app.setPath('userData', join(app.getPath('appData'), 'MesaCloud Local'));

let database: Connection | undefined;
let mainWindow: BrowserWindow | undefined;
function logError(error: unknown): void {
  if (!app.isPackaged) console.error('[main]', error);
  try {
    const logDir = join(app.getPath('userData'), 'logs');
    mkdirSync(logDir, { recursive: true });
    appendFileSync(join(logDir, 'main.log'), `${new Date().toISOString()} ${error instanceof Error ? error.stack : String(error)}\n`);
  } catch { console.error('No se pudo escribir el registro local.'); }
}
const lock = app.requestSingleInstanceLock();
if (!lock) {
  if (!app.isPackaged) console.warn('[dev] Ya hay una instancia abierta para este perfil.');
  app.quit();
}
else {
  app.on('second-instance', () => { if (mainWindow?.isMinimized()) mainWindow.restore(); mainWindow?.focus(); });
  app.whenReady().then(async () => {
    app.setAppUserModelId('mx.mesacloud.local');
    const devUrl = !app.isPackaged ? process.env.MESACLOUD_DEV_URL : undefined;
    if (devUrl && devUrl !== 'http://127.0.0.1:5173') throw new Error('Servidor de desarrollo no autorizado.');
    if (devUrl) process.on('message', message => {
      if (typeof message === 'object' && message !== null && 'type' in message && message.type === 'mesacloud:dev-stop') app.quit();
    });
    const rendererUrl = devUrl ? `${devUrl}/` : pathToFileURL(join(__dirname, '../renderer/index.html')).href;
    const databasePath = join(app.getPath('userData'), 'data', 'mesacloud.sqlite');
    database = await openAppDatabase(databasePath, loadMigrations(join(__dirname, '../migrations')), app.getPath('userData'), app.getVersion());
    const service = new FoundationService(database, databasePath, app.getVersion());
    const auth = new AuthService(database);
    const gate = new OperationGate(() => {
      const schema = database?.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()?.version;
      return schema === 10 ? service.preparation.maintenanceBlocker() ?? service.floor.maintenanceBlocker() ?? service.cash.maintenanceBlocker() ?? service.orders.maintenanceBlocker() : 'Esta versión no conoce el estado operativo del esquema actual. No se puede reiniciar para actualizar.';
    });
    const updates = createUpdates(database, gate, Boolean(testProfile), logError);
    app.on('before-quit', updates.stop);
    const devices=printerDevices(()=>mainWindow);
    const api = new LocalApi(auth, service, updates.service,devices);
    const mutations: readonly string[] = [IPC.prepWrite,IPC.floorWrite,IPC.savePrintConfig,IPC.printReceipt,IPC.cashWrite, IPC.changeOrder, IPC.saveCategory, IPC.saveProduct, IPC.recoverOwner, IPC.rotateRecovery, IPC.bootstrap, IPC.login, IPC.logout, IPC.saveRestaurant, IPC.saveUser, IPC.changePassword, IPC.setUpdateChannel, IPC.downloadUpdate];

    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    // Renderer has no remote resources; updater uses its own restricted network session.
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      const local = details.url.startsWith('file://') || details.url.startsWith('devtools://');
      const development = devUrl && (details.url.startsWith(`${devUrl}/`) || details.url.startsWith('ws://127.0.0.1:5173/'));
      callback({ cancel: !local && !development });
    });
    for (const channel of Object.values(IPC)) {
      ipcMain.handle(channel, (event, input: unknown) => {
        if (!mainWindow || event.sender !== mainWindow.webContents || !isTrustedSender(event.senderFrame?.url ?? '', rendererUrl, event.senderFrame === event.sender.mainFrame)) {
          return { ok: false, error: { code: 'FORBIDDEN', message: 'Origen no autorizado.' } };
        }
        return safeAsyncResult(() => {
          // Installation acquires maintenance itself, but its audit write must also respect an existing lock.
          if (channel === IPC.installUpdate) gate.assertWritable();
          return mutations.includes(channel)
          ? gate.run(() => api.execute(String(event.sender.id), channel, input))
          : api.execute(String(event.sender.id), channel, input);
        }, logError);
      });
    }
    mainWindow = new BrowserWindow({
      width: 1320, height: 900, minWidth: 820, minHeight: 640,
      title: 'MesaCloud Local', backgroundColor: '#f4f6f8', show: false, autoHideMenuBar: true,
      icon: app.isPackaged ? join(process.resourcesPath, 'icon.ico') : join(app.getAppPath(), 'build', 'icon.ico'),
      webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
    });
    mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const context = String(mainWindow.webContents.id);
    mainWindow.webContents.on('destroyed', () => auth.clear(context));
    const lockSession = () => {
      auth.clear(context);
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('session:revoked');
    };
    powerMonitor.on('lock-screen', lockSession);
    powerMonitor.on('suspend', lockSession);
    mainWindow.webContents.on('will-navigate', event => event.preventDefault());
    mainWindow.webContents.on('will-attach-webview', event => event.preventDefault());
    mainWindow.webContents.on('render-process-gone', (_event, details) => {
      auth.clear(context);
      logError(new Error(`Renderer terminado: ${details.reason}`));
      if (details.reason !== 'clean-exit') dialog.showErrorBox('MesaCloud Local', 'La ventana se cerró inesperadamente. Reinicia la aplicación. Los datos guardados permanecen en el equipo.');
    });
    if (devUrl) {
      const contents = mainWindow.webContents;
      contents.on('preload-error', (_event, path, error) => console.error('[preload]', path, error));
      contents.on('console-message', details => {
        if (details.level === 'error') console.error('[renderer]', details.sourceId, details.lineNumber, details.message);
      });
      contents.on('did-fail-load', (_event, code, message, url, mainFrame) => {
        if (mainFrame) console.error('[renderer] Falló la navegación:', code, message, url);
      });
    }
    mainWindow.once('ready-to-show', () => {
      mainWindow?.show();
      if (devUrl) console.log('[dev] BrowserWindow visible:', mainWindow?.isVisible());
    });
    await mainWindow.loadURL(rendererUrl);
    app.prependOnceListener('before-quit',startPrinting(service.printing,gate,devices.list,logError));
  }).catch(error => {
    logError(error);
    dialog.showErrorBox('No se pudo iniciar MesaCloud Local', `Tus archivos se conservaron. Consulta ${join(app.getPath('userData'), 'logs', 'main.log')} para el diagnóstico.`);
    app.quit();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { database?.close(); database = undefined; });
}
