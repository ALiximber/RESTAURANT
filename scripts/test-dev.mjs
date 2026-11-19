import { createServer } from 'vite';
import { _electron as electron } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { buildElectron } from './build.mjs';

await buildElectron();
const profile = await mkdtemp(join(tmpdir(), 'mesacloud-dev-smoke-'));
const server = await createServer();
let app;
try {
  await server.listen();
  const env = { ...process.env, MESACLOUD_DEV_URL: 'http://127.0.0.1:5173' };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ args: [resolve('.'), `--mesacloud-test-profile=${profile}`], env });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('heading', { name: 'Crea la cuenta propietaria' }).waitFor();
  assert.deepEqual(errors, []);
  const result = await page.evaluate(() => window.mesaCloud.authState());
  assert.equal(result.ok, true);
  assert.equal(result.data.needsSetup, true);
  console.log('PASS: ventana de desarrollo, CSP con nonce, React e IPC funcionales.');
} finally {
  await app?.close();
  await server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
