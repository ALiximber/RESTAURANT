import { _electron as electron } from '@playwright/test';
import { mkdtemp, mkdir, readFile, writeFile, copyFile, readdir, access, open } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import { resolve, join, basename } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { extractFile, uncache } from '@electron/asar';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';

const exec = promisify(execFile);
const root = await mkdtemp(resolve('artifacts/update-live-'));
// Legacy test builds derive their updater cache name from the profile basename.
const profile = join(root, basename(root) + '-profile'); const installed = join(root, 'installed');
const feed = join(root, 'feed', 'beta'); const configFile = join(root, 'updates-test.json');
const sourceInstaller = resolve('artifacts/update-versions/v1/MesaCloud-Update-Test-0.2.1-test.1-Setup.exe');
const targetInstaller = resolve('artifacts/update-versions/v2/MesaCloud-Update-Test-0.2.1-test.2-Setup.exe');
await access(sourceInstaller); await access(targetInstaller); await mkdir(feed, { recursive: true });
const keys = generateKeyPairSync('ed25519'); const keyFile = join(root, 'test-key.pem');
await writeFile(keyFile, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
await exec(process.execPath, ['scripts/sign-update.mjs', targetInstaller, feed, '0.2.1-test.2', 'beta', '0.2.1-test.1', keyFile], { windowsHide: true });
const manifest = await readFile(join(feed, 'manifest.json'), 'utf8'); const metadata = await readFile(join(feed, 'beta.yml'), 'utf8');
let server; let application; let page; let installedOk = false; const evidence = [];
const record = message => { evidence.push(message); console.log(`PASS: ${message}`); };
async function until(predicate, label, timeout = 90000) {
  const end = Date.now() + timeout;
  while (!await predicate()) { if (Date.now() > end) throw new Error(label); await new Promise(resolve => setTimeout(resolve, 250)); }
}
async function launch() {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.MESACLOUD_DEV_URL;
  for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') delete env[name];
  env.Path = join(process.env.SystemRoot, 'System32');
  application = await electron.launch({ executablePath: join(installed, 'MesaCloud Update Test.exe'), args: [`--mesacloud-test-profile=${profile}`, `--mesacloud-update-test-config=${configFile}`], env });
  page = await application.firstWindow();
  await page.getByRole('heading', { name: /Crea la cuenta propietaria|Inicia sesión/ }).waitFor();
  return page;
}
const state = async () => (await page.evaluate(() => window.mesaCloud.updateStatus())).data;
async function authenticate(initial = false) {
  const result = await page.evaluate(initial => initial
    ? window.mesaCloud.bootstrap({ displayName: 'Update Test Owner', username: 'test.owner', password: 'Update-local-test-2026!' })
    : window.mesaCloud.login({ username: 'test.owner', password: 'Update-local-test-2026!' }), initial);
  assert.equal(result.ok, true); await page.reload(); await page.getByRole('heading', { name: /Un buen servicio|Bienvenido a|Operación de/ }).waitFor();
}
try {
  server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://127.0.0.1').pathname;
    if (!/^\/beta\/[A-Za-z0-9._-]+$/.test(path)) { response.writeHead(404).end(); return; }
    const file = join(feed, path.slice('/beta/'.length));
    try {
      if (file.endsWith('.exe')) {
        const { size } = await (await import('node:fs/promises')).stat(file);
        response.writeHead(200, { 'Content-Length': size, 'Content-Type': 'application/octet-stream' });
        const stream = createReadStream(file, { highWaterMark: 1024 * 1024 });
        response.on('close', () => stream.destroy());
        for await (const chunk of stream) { if (response.destroyed) break; response.write(chunk); await new Promise(resolve => setTimeout(resolve, 12)); }
        response.end();
      } else { const data = await readFile(file); response.writeHead(200, { 'Content-Length': data.length }); response.end(data); }
    } catch { if (!response.headersSent) response.writeHead(404); response.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await writeFile(configFile, JSON.stringify({ enabled: true, mode: 'local-test', feeds: { stable: `http://127.0.0.1:${port}/stable/`, beta: `http://127.0.0.1:${port}/beta/` }, defaultChannel: 'beta', publisherSubjects: [], publicKeyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() }));
  await exec(sourceInstaller, ['/S', `/D=${installed}`], { windowsHide: true, windowsVerbatimArguments: true, timeout: 120000 }); installedOk = true;
  await until(async () => access(join(installed, 'MesaCloud Update Test.exe')).then(() => true).catch(() => false), 'No se instaló la versión fuente');
  await launch(); await authenticate(true);
  assert.equal((await state()).currentVersion, '0.2.1-test.1');
  const before = await page.evaluate(async () => {
    const saved = await window.mesaCloud.saveRestaurant({ name: 'Negocio conservado al actualizar', address: 'Dirección real de prueba', phone: '', timezone: 'America/Mexico_City', expectedVersion: 0 });
    if (!saved.ok) throw new Error(saved.error.message); return (await window.mesaCloud.getStatus()).data;
  });
  const forged = JSON.parse(manifest); forged.signature = Buffer.alloc(64).toString('base64'); await writeFile(join(feed, 'manifest.json'), JSON.stringify(forged));
  assert.equal((await page.evaluate(() => window.mesaCloud.checkUpdates())).data.phase, 'error');
  record('Firma de manifiesto inválida rechazada por la aplicación instalada.');
  await writeFile(join(feed, 'manifest.json'), manifest);
  await writeFile(join(feed, 'beta.yml'), metadata.replace('version: 0.2.1-test.2', 'version: 9.0.0'));
  assert.equal((await page.evaluate(() => window.mesaCloud.checkUpdates())).data.phase, 'error');
  record('Metadatos que no coinciden con la versión firmada rechazados.');
  await writeFile(join(feed, 'beta.yml'), metadata);
  assert.equal((await page.evaluate(() => window.mesaCloud.checkUpdates())).data.phase, 'available');
  const feedExe = join(feed, 'MesaCloud-Update-Test-0.2.1-test.2-Setup.exe');
  const handle = await open(feedExe, 'r+'); await handle.write(Buffer.from([0]), 0, 1, 0); await handle.close();
  assert.equal((await page.evaluate(() => window.mesaCloud.downloadUpdate())).data.phase, 'error');
  record('Descarga alterada rechazada por SHA-512, sin instalar.');
  await copyFile(targetInstaller, feedExe);
  assert.equal((await page.evaluate(() => window.mesaCloud.checkUpdates())).data.phase, 'available');
  const denied = await page.evaluate(() => window.mesaCloud.installUpdate({ version: '0.2.1-test.2', approved: false }));
  assert.equal(denied.ok, false);
  const download = page.evaluate(() => window.mesaCloud.downloadUpdate());
  let sawProgress = false;
  await until(async () => { const value = await state(); if (value.phase === 'downloading' && value.percent > 0) sawProgress = true; return value.phase === 'ready' || value.phase === 'error'; }, 'Descarga no terminó');
  assert.equal((await download).data.phase, 'ready'); assert.equal(sawProgress, true);
  record('Detección, descarga real, progreso y verificación del instalador NSIS.');
  await application.close(); application = undefined;
  await launch(); await authenticate(); assert.equal((await state()).currentVersion, '0.2.1-test.1');
  record('Cerrar normalmente con una descarga pendiente NO instala la actualización.');
  await page.evaluate(() => window.mesaCloud.checkUpdates());
  assert.equal((await page.evaluate(() => window.mesaCloud.downloadUpdate())).data.phase, 'ready');
  await page.getByRole('button', { name: 'Actualizaciones', exact: true }).click();
  await page.getByRole('button', { name: 'Reiniciar e instalar', exact: true }).click();
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  assert.equal((await state()).phase, 'ready');
  await page.getByRole('button', { name: 'Reiniciar e instalar', exact: true }).click();
  await page.screenshot({ path: join(root, 'autorizacion.png'), fullPage: true });
  await page.getByRole('button', { name: 'Autorizar reinicio', exact: true }).click();
  await until(() => application.process().exitCode !== null, 'La aplicación no cerró tras la autorización'); application = undefined;
  const archive = join(installed, 'resources', 'app.asar');
  await until(() => {
    try {
      // NSIS replaces this file in place. Cached offsets belong to the previous package.
      uncache(archive);
      return JSON.parse(extractFile(archive, 'package.json').toString()).version === '0.2.1-test.2';
    } catch { return false; }
  }, 'No se instaló el destino');
  await launch(); await authenticate();
  assert.equal((await state()).currentVersion, '0.2.1-test.2');
  const after = (await page.evaluate(() => window.mesaCloud.getStatus())).data;
  assert.equal(after.schemaVersion, 12);
  record(`Migración de esquema ${before.schemaVersion} a ${after.schemaVersion} con PATH limitado a System32.`);
  assert.equal(after.installationId, before.installationId); assert.deepEqual(after.restaurant, before.restaurant);
  assert.ok((await readdir(join(profile, 'backups', 'updates'))).some(file => file.endsWith('.sqlite.json')));
  record('Reinicio autorizado actualiza test.1 a test.2 y conserva SQLite, identidad, propietario y configuración; respaldo previo creado.');
  await new Promise(resolve => server.close(resolve)); server = undefined;
  assert.equal((await page.evaluate(() => window.mesaCloud.checkUpdates())).data.phase, 'error');
  assert.equal((await page.evaluate(() => window.mesaCloud.saveRestaurant({ name: 'Operación local sin servidor', address: '', phone: '', timezone: 'America/Mexico_City', expectedVersion: 1 }))).ok, true);
  record('Servidor de actualización apagado: el error no bloquea el guardado local.');
} finally {
  await application?.close().catch(() => {});
  if (server) await new Promise(resolve => server.close(resolve));

  if (installedOk) {
    const uninstaller = join(installed, 'Uninstall MesaCloud Update Test.exe');
    await exec(uninstaller, ['/S'], { windowsHide: true, timeout: 120000 });
    await until(() => access(join(installed, 'MesaCloud Update Test.exe')).then(() => false, () => true), 'El ejecutable sigue instalado');
    if (evidence.some(message => message.startsWith('Servidor de actualización apagado'))) {
      const preserved = new DatabaseSync(join(profile, 'data', 'mesacloud.sqlite'), { readOnly: true });
      try { assert.equal(preserved.prepare('SELECT name FROM restaurant').get().name, 'Operación local sin servidor'); }
      finally { preserved.close(); }
      record('Desinstalación del producto de prueba conserva la base y el último guardado del perfil aislado.');
    }
  }
  await writeFile(join(root, 'results.json'), JSON.stringify({ evidence, signedWith: 'ephemeral test Ed25519 key', authenticode: 'Not tested with a valid commercial certificate; mandatory in production.' }, null, 2));
  console.log(`Evidencia local: ${root}`);
}
