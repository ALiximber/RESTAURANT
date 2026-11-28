import {AppError} from '../domain/errors';
import {prepCommand} from '../shared/preparation';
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
import { LanService } from '../application/lan-service';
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
      return schema === 13 ? service.preparation.maintenanceBlocker() ?? service.floor.maintenanceBlocker() ?? service.cash.maintenanceBlocker() ?? service.orders.maintenanceBlocker() : 'Esta versión no conoce el estado operativo del esquema actual. No se puede reiniciar para actualizar.';
    });
    const updates = createUpdates(database, gate, Boolean(testProfile), logError);
    app.on('before-quit', updates.stop);
    const devices=printerDevices(()=>mainWindow);
    const lan = new LanService({
      db: database,
      auth,
      foundation: service,
      gate,
      userDataDir: app.getPath('userData'),
      appVersion: app.getVersion(),
      executablePath: process.execPath,
      rendererDistDir: join(__dirname, '../renderer'),
      logError,
    });
    const api = new LocalApi(auth, service, updates.service, devices, lan);
    await lan.restoreIfEnabled();
    app.prependOnceListener('before-quit', () => { void lan.stopRuntime(); });
    const mutations: readonly string[] = [IPC.lanConfigure,IPC.lanStartPairing,IPC.lanCancelPairing,IPC.lanAuthorizeDevice,IPC.lanRevokeDevice,IPC.lanRotateTls,IPC.lanExportCa,IPC.lanFirewall,IPC.kdsAlerts,IPC.kdsConfigure,IPC.prepWrite,IPC.floorWrite,IPC.savePrintConfig,IPC.printReceipt,IPC.splitBill,IPC.cashWrite, IPC.changeOrder, IPC.saveCategory, IPC.saveProduct, IPC.recoverOwner, IPC.rotateRecovery, IPC.bootstrap, IPC.login, IPC.logout, IPC.saveRestaurant, IPC.saveUser, IPC.changePassword, IPC.setUpdateChannel, IPC.downloadUpdate];

    let kitchenWindow:BrowserWindow|undefined;
    function trustedWindow(contents:Electron.WebContents|null){return !!contents && (contents===mainWindow?.webContents || contents===kitchenWindow?.webContents) && isTrustedSender(contents.getURL(),rendererUrl,true);}
    session.defaultSession.setPermissionRequestHandler((contents,permission,callback)=>callback(permission==='fullscreen'&&trustedWindow(contents)));
    session.defaultSession.setPermissionCheckHandler((contents,permission)=>permission==='fullscreen'&&trustedWindow(contents));
    const release=service.changes.subscribe(orderId=>{
      for(const win of [mainWindow,kitchenWindow]){
        if(!win||win.isDestroyed()||!trustedWindow(win.webContents))continue;
        const user=auth.state(String(win.webContents.id)).identity;
        if(!user||user.user.mustChangePassword||!(user.permissions.includes('prep.read')||user.permissions.includes('orders.work')||user.permissions.includes('floor.read')||user.permissions.includes('cash.work')))continue;
        if(orderId&&user.user.role==='waiter'){try{service.orders.read(orderId,user);}catch{continue;}}
        win.webContents.send('kds:changed');
      }
    });
    app.once('before-quit',release);
    async function openKitchen(){
      if(kitchenWindow&&!kitchenWindow.isDestroyed()){if(kitchenWindow.isMinimized())kitchenWindow.restore();kitchenWindow.focus();return;}
      const win=new BrowserWindow({width:1120,height:800,minWidth:640,minHeight:480,show:false,autoHideMenuBar:true,title:'Cocina · MesaCloud Local',webPreferences:{preload:join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true}});
      kitchenWindow=win;const ctx=String(win.webContents.id);
      win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      win.webContents.on('will-navigate',event=>event.preventDefault());win.webContents.on('will-attach-webview',event=>event.preventDefault());
      win.webContents.on('render-process-gone',()=>auth.clear(ctx));
      win.on('closed',()=>{auth.clear(ctx);kitchenWindow=undefined;});
      win.once('ready-to-show',()=>win.show());
      try{await win.loadURL(rendererUrl+'#cocina');}catch(e){if(!win.isDestroyed())win.close();throw e;}
    }
    const kitchenChannels:readonly string[]=[IPC.authState,IPC.login,IPC.logout,IPC.changePassword,IPC.recoverOwner,IPC.kdsAlerts,IPC.kdsBoard,IPC.kdsConfigure,IPC.kdsMappings,IPC.prepEvents,IPC.prepWrite];
    // Renderer has no remote resources; updater uses its own restricted network session.
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      const local = details.url.startsWith('file://') || details.url.startsWith('devtools://');
      const development = devUrl && (details.url.startsWith(`${devUrl}/`) || details.url.startsWith('ws://127.0.0.1:5173/'));
      callback({ cancel: !local && !development });
    });
    for (const channel of Object.values(IPC)) {
      ipcMain.handle(channel, (event, input: unknown) => {
        if (!trustedWindow(event.sender) || !isTrustedSender(event.senderFrame?.url ?? '', rendererUrl, event.senderFrame === event.sender.mainFrame)) {
          return { ok: false, error: { code: 'FORBIDDEN', message: 'Origen no autorizado.' } };
        }
        return safeAsyncResult(() => {
          const ctx=String(event.sender.id);
          if(event.sender===kitchenWindow?.webContents){
            if(!kitchenChannels.includes(channel))throw new AppError('FORBIDDEN','Operación ajena a la ventana de cocina.');
            if(channel===IPC.prepWrite){auth.require(ctx,'prep.cook');const {action}=prepCommand.parse(input);if(action.type!=='group'&&action.type!=='advance')throw new AppError('FORBIDDEN','Usa Comandas para supervisar esta operación.');}
          }
          if(channel===IPC.openKitchen){auth.require(ctx,'workspace.read');return openKitchen();}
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
    mainWindow.on('closed',()=>{mainWindow=undefined;kitchenWindow?.close();});
    mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const context = String(mainWindow.webContents.id);
    mainWindow.webContents.on('destroyed', () => auth.clear(context));
    const lockSession = () => {
      auth.clear(context);
      if(kitchenWindow&&!kitchenWindow.isDestroyed()){auth.clear(String(kitchenWindow.webContents.id));kitchenWindow.webContents.send('session:revoked');}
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
