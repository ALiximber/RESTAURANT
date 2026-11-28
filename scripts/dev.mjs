import { createServer, build as buildVite } from 'vite';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, watch } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import electron from 'electron';
import { buildElectron } from './build.mjs';

// Vite owns renderer HMR. This supervisor owns main/preload and their dependencies.
const profile = process.argv.find(arg => arg.startsWith('--profile='))?.slice('--profile='.length);
const automation = process.argv.includes('--automation');
const server = await createServer();
let child; let stopping = false; let restarting = false; let pending = false; let timer;
const env = { ...process.env, MESACLOUD_DEV_URL: 'http://127.0.0.1:5173' };
delete env.ELECTRON_RUN_AS_NODE;
const watchers = [];
const directories = ['src/electron', 'src/application', 'src/domain', 'src/shared', 'src/infrastructure'];
const sourceFile = /\.(ts|sql|json)$/i;
function sourceSnapshot() {
  const files = new Map();
  for (const directory of directories) {
    for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !sourceFile.test(entry.name)) continue;
      const path = join(entry.parentPath, entry.name);
      files.set(path, createHash('sha256').update(readFileSync(path)).digest('hex'));
    }
  }
  return files;
}
let observed;
function schedule() {
  clearTimeout(timer);
  timer = setTimeout(() => void rebuild(), 250);
}

async function stopElectron() {
  if (!child || child.exitCode !== null) return;
  const current = child;
  await new Promise(resolveExit => {
    const fallback = setTimeout(() => {
      console.error('[dev] Cierre de desarrollo excedió 8 s; terminando el proceso de desarrollo.');
      current.kill();
    }, 8000);
    current.once('exit', () => { clearTimeout(fallback); resolveExit(); });
    if (current.connected) current.send({ type: 'mesacloud:dev-stop' }, error => { if (error) current.kill(); });
    else current.kill();
  });
}
function launch() {
  const args = ['.', ...(profile ? [`--mesacloud-test-profile=${resolve(profile)}`] : []), ...(automation ? ['--remote-debugging-port=0'] : [])];
  // Electron is the interactive GUI. SW_HIDE can hide its first native window on Windows.
  child = spawn(electron, args, { env, stdio: ['inherit', 'inherit', 'inherit', 'ipc'] });
  console.log(`[dev] Electron PID ${child.pid}`);
  child.on('error', error => { console.error(error); void shutdown(1); });
  child.on('exit', code => { if (!restarting && !stopping) void shutdown(code ?? 0); });
}
async function rebuild() {
  if (stopping) return;
  if (restarting) { pending = true; return; }
  restarting = true;
  try {
    const current = sourceSnapshot();
    const changed = [...new Set([...observed.keys(), ...current.keys()])].filter(path => current.get(path) !== observed.get(path));
    if (!changed.length) return;
    observed = current;
    console.log('[dev] Compilando main/preload por cambios en:', changed.join(', '));
    await buildElectron(); // Failed builds leave the current app alive.
    await stopElectron();
    if (!stopping) launch();
  } catch (error) { console.error('[dev] No se reinició Electron: corrige el error de compilación.', error); }
  finally { restarting = false; if (pending && !stopping) { pending = false; void rebuild(); } }
}
async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true; clearTimeout(timer);
  for (const watcher of watchers) watcher.close();
  await stopElectron(); await server.close(); process.exitCode = code;
}
try {
  observed = sourceSnapshot();
  await buildElectron();
  if (!existsSync('dist/renderer/index.html')) await buildVite();
  await server.listen();
  const response = await fetch(env.MESACLOUD_DEV_URL, { signal: AbortSignal.timeout(15000) });
  if (!response.ok || !(await response.text()).includes('/src/renderer/main.tsx')) throw new Error('Vite no entregó la entrada del renderer.');
  console.log('[dev] Vite disponible en', env.MESACLOUD_DEV_URL);
  launch();
  for (const directory of directories) {
    watchers.push(watch(directory, { recursive: true }, (_event, file) => {
      if (!file || sourceFile.test(String(file))) schedule();
    }));
  }
  schedule(); // Include edits made while the initial build and Vite were starting.
  console.log('[dev] React/CSS: HMR. Main/preload/servicios/migraciones: reinicio controlado.');
  process.on('SIGINT', () => void shutdown()); process.on('SIGTERM', () => void shutdown());
  process.on('message', message => { if (automation && message?.type === 'mesacloud:dev-stop') void shutdown(); });
} catch (error) { console.error(error); await shutdown(1); }
