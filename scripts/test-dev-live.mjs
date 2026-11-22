import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm, mkdir, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';

const profile = await mkdtemp(join(tmpdir(), 'mesa-hmr-'));
const originals = new Map(); const edited = new Map(); const endpoints = []; const pids = [];
let output = ''; let browser;
const child = spawn(process.execPath, ['scripts/dev.mjs', '--automation', `--profile=${profile}`], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
  output += chunk.toString();
  for (const match of output.matchAll(/DevTools listening on (ws:\/\/[^\s]+)/g)) if (!endpoints.includes(match[1])) endpoints.push(match[1]);
  for (const match of output.matchAll(/\[dev\] Electron PID (\d+)/g)) if (!pids.includes(match[1])) pids.push(match[1]);
});
async function until(predicate, label, timeout = 30000) {
  const end = Date.now() + timeout;
  while (!predicate()) { if (Date.now() > end || child.exitCode !== null) throw new Error(`${label}\n${output}`); await new Promise(resolve => setTimeout(resolve, 100)); }
}
async function connect(index) {
  await until(() => endpoints.length > index, `Sin endpoint ${index}`);
  browser = await chromium.connectOverCDP(endpoints[index]);
  await until(() => Boolean(browser.contexts()[0]?.pages().length), 'Sin ventana');
  const page = browser.contexts()[0].pages()[0];
  await expect(page.getByRole('heading', { name: /Crea la cuenta propietaria|Inicia sesión/ })).toBeVisible();
  assert.equal(await page.evaluate(async () => (await window.mesaCloud.authState()).ok), true);
  if (process.platform === 'win32') {
    await expect.poll(() => execFileSync('powershell.exe', ['-NoProfile', '-Command',
      `$p = Get-Process -Id ${pids[index]}; ($p.MainWindowHandle -ne 0 -and $p.MainWindowTitle -eq 'MesaCloud Local')`],
      { windowsHide: true, encoding: 'utf8' }).trim()).toBe('True');
  }
  return page;
}
async function edit(path, transform) {
  const current = await readFile(path, 'utf8');
  if (!originals.has(path)) originals.set(path, current);
  else assert.equal(current, edited.get(path), `Archivo modificado por otra operación: ${path}`);
  const next = transform(current); edited.set(path, next); await writeFile(path, next);
}
try {
  let page = await connect(0);
  // Windows watchers can report a save even when the source bytes did not change.
  const path = 'src/domain/money.ts';
  const times = await stat(path);
  await utimes(path, times.atime, times.mtime);
  await new Promise(resolve => setTimeout(resolve, 1200));
  assert.equal(output.includes('[dev] Compilando main/preload'), false);
  assert.equal(pids.length, 1);
  console.log('PASS: ventana visible, React e IPC disponibles y cambio de metadatos sin recompilación.');
  await page.getByLabel('Tu nombre', { exact: true }).fill('Estado conservado');
  await mkdir('artifacts', { recursive: true });
  const report = await mkdtemp(join('artifacts', 'dev-watch-'));
  const navigations = [];
  const observeFrame = frame => { if (frame === page.mainFrame()) navigations.push(frame.url()); };
  page.on('framenavigated', observeFrame);
  try {
    await writeFile(join(report, 'index.html'), '<title>Reporte temporal</title>');
    await new Promise(resolve => setTimeout(resolve, 450));
  } finally { await rm(report, { recursive: true, force: true }); }
  await new Promise(resolve => setTimeout(resolve, 450));
  page.off('framenavigated', observeFrame);
  assert.equal(navigations.length, 0);
  await expect(page.getByLabel('Tu nombre', { exact: true })).toHaveValue('Estado conservado');
  console.log('PASS: crear y retirar un reporte HTML mantiene la ventana y el formulario.');
  await edit('src/renderer/components/ui/field.tsx', source => source.replaceAll('className="field"', 'className="field hmr-check"'));
  await expect(page.locator('.hmr-check').first()).toBeVisible();
  await expect(page.getByLabel('Tu nombre', { exact: true })).toHaveValue('Estado conservado');
  await edit('src/renderer/design-system.css', source => `${source}\n:root { --dev-live-probe: ready; }\n`);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--dev-live-probe').trim())).toBe('ready');
  assert.equal(pids.length, 1); console.log('PASS: HMR de React/CSS conserva formulario y PID.');
  await page.getByLabel('Usuario', { exact: true }).fill('hmr.owner');
  await page.getByLabel('Contraseña', { exact: true }).fill('Prueba-HMR-local-2026!');
  await page.getByLabel('Confirma la contraseña', { exact: true }).fill('Prueba-HMR-local-2026!');
  await page.getByRole('button', { name: 'Crear cuenta propietaria' }).click();
  await page.getByRole('button', { name: 'Ya guardé mi clave' }).click();
  await expect(page.getByRole('heading', { name: 'Un buen servicio empieza aquí.' })).toBeVisible();
  assert.equal((await page.evaluate(() => window.mesaCloud.saveRestaurant({ name: 'Negocio persistente HMR', address: '', phone: '', timezone: 'America/Mexico_City', expectedVersion: 0 }))).ok, true);
  await edit('src/electron/main.ts', source => `${source}\n// live-reload main integration probe\n`);
  page = await connect(1); await expect(page.getByRole('heading', { name: 'Inicia sesión' })).toBeVisible();
  await edit('src/electron/preload.ts', source => `${source}\n// live-reload preload integration probe\n`);
  page = await connect(2);
  await page.getByLabel('Usuario', { exact: true }).fill('hmr.owner');
  await page.getByLabel('Contraseña', { exact: true }).fill('Prueba-HMR-local-2026!');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Operación de Negocio persistente HMR' })).toBeVisible();
  assert.equal(pids.length, 3); assert.equal(output.includes('excedió 8 s'), false);
  console.log('PASS: main y preload reinician limpiamente; SQLite y cuenta se conservan, sesión cerrada.');
  await edit('src/electron/preload.ts', source => `${source}\nexport const = ;\n`);
  await until(() => output.includes('No se reinició Electron'), 'No se detectó la compilación fallida');
  assert.equal(pids.length, 3);
  assert.equal((await page.evaluate(() => window.mesaCloud.getStatus())).ok, true);
  console.log('PASS: error de compilación conserva la aplicación anterior en funcionamiento.');
} finally {
  if (child.exitCode === null) {
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.send({ type: 'mesacloud:dev-stop' });
    const timeout = setTimeout(() => { if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }); else child.kill(); }, 15000);
    await exited; clearTimeout(timeout);
  }
  for (const [path, original] of originals) {
    if (await readFile(path, 'utf8') === edited.get(path)) await writeFile(path, original);
    else console.error(`No se restauró ${path}: contiene cambios ajenos a la prueba.`);
  }
  await mkdir('artifacts', { recursive: true }); await writeFile('artifacts/dev-live.log', output);
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
