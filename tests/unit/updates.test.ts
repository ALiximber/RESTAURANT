import { describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { validateConfig, verifyManifest, verifyInstaller, fileDigest, verifyAuthenticode, type UpdateConfig } from '../../src/infrastructure/updates/trust';
import { snapshotBeforeUpdate } from '../../src/infrastructure/updates/backup';
import { UpdateService, type UpdateDependencies } from '../../src/application/update-service';
import { OperationGate } from '../../src/application/operation-gate';
import { openDatabase, loadMigrations } from '../../src/infrastructure/database/database';
import { installUpdateSchema, type SignedRelease } from '../../src/shared/updates';

const keys = generateKeyPairSync('ed25519');
const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const config: UpdateConfig = { enabled: true, mode: 'production', feeds: { stable: 'https://updates.example.invalid/stable/', beta: 'https://updates.example.invalid/beta/' }, publicKeyPem, publisherSubjects: ['CN=MesaCloud'], defaultChannel: 'stable' };
const release: SignedRelease = { version: '0.3.0', minimumVersion: '0.2.0', channel: 'stable', filename: 'MesaCloud-0.3.0.exe', size: 100, sha512: Buffer.alloc(64).toString('base64') };
function envelope(value = release) { const payload = Buffer.from(JSON.stringify(value)); return JSON.stringify({ payload: payload.toString('base64'), signature: sign(null, payload, keys.privateKey).toString('base64') }); }
function fixture(options: { backupError?: boolean; offline?: boolean; mismatch?: boolean; blocker?: () => string | null } = {}) {
  const install = vi.fn(); const gate = new OperationGate(options.blocker);
  const verifyFile = vi.fn(async () => {}); const backup = vi.fn(async () => { if (options.backupError) throw new Error('disk full'); return '/backup.sqlite'; });
  const dependencies: UpdateDependencies = {
    engine: () => ({ check: async () => ({ version: options.mismatch ? '0.4.0' : release.version, files: [{ url: release.filename, sha512: release.sha512, size: release.size }] }), download: async progress => { progress(45); return '/update.exe'; }, install }),
    manifest: async () => { if (options.offline) throw new Error('offline'); return envelope(); }, verifyFile, backup, log: () => {}, saveChannel: () => {},
  };
  return { service: new UpdateService(config, '0.2.0', 'stable', gate, dependencies), gate, install, verifyFile, backup };
}
describe('confianza de actualizaciones', () => {
  it('verifica firma, canal, versión mínima y rechaza manifiesto alterado', () => {
    expect(verifyManifest(envelope(), publicKeyPem, 'stable', '0.2.0')).toEqual(release);
    const altered = JSON.parse(envelope()); altered.payload = Buffer.from(JSON.stringify({ ...release, filename: 'attack.exe' })).toString('base64');
    expect(() => verifyManifest(JSON.stringify(altered), publicKeyPem, 'stable', '0.2.0')).toThrow('Firma');
    expect(() => verifyManifest(envelope(), publicKeyPem, 'beta', '0.2.0')).toThrow('canal');
    expect(() => verifyManifest(envelope(), publicKeyPem, 'stable', '0.1.0')).toThrow('intermedia');
    expect(() => verifyManifest(envelope(), publicKeyPem, 'stable', '0.4.0')).toThrow('regresiones');
  });
  it('exige HTTPS y firmantes en producción y restringe pruebas a loopback y builds test', () => {
    expect(validateConfig(config, '0.2.0', false)).toEqual(config);
    expect(() => validateConfig({ ...config, publisherSubjects: [] }, '0.2.0', false)).toThrow('firmante');
    expect(() => validateConfig({ ...config, feeds: { ...config.feeds, beta: 'http://public.invalid' } }, '0.2.0', false)).toThrow('HTTPS');
    const testConfig = { ...config, mode: 'local-test', feeds: { stable: 'http://127.0.0.1:1234/stable', beta: 'http://127.0.0.1:1234/beta' } };
    expect(() => validateConfig(testConfig, '0.2.0', true)).toThrow('versión -test');
    expect(() => validateConfig(testConfig, '0.2.1-test.1', false)).toThrow('perfil aislado');
    expect(validateConfig(testConfig, '0.2.1-test.1', true).enabled).toBe(true);
    expect(installUpdateSchema.safeParse({ version: '0.3.0', approved: false }).success).toBe(false);
  });
  it('rechaza archivo alterado y un archivo sin firma Windows válida', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mesa-trust-')); const path = join(directory, 'test.exe');
    try {
      await writeFile(path, 'actual test bytes'); const expected = { ...release, size: 17, sha512: await fileDigest(path) };
      await expect(verifyInstaller(path, expected)).resolves.toBeUndefined();
      await writeFile(path, 'other test bytes!'); await expect(verifyInstaller(path, expected)).rejects.toThrow('no coincide');
      await expect(verifyAuthenticode(path, ['CN=MesaCloud'])).rejects.toBeDefined();
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});
describe('orquestación de actualización (adaptador de prueba)', () => {
  it('separa verificar, descargar y autorizar; revalida y respalda antes de instalar', async () => {
    const { service, install, verifyFile, backup } = fixture();
    expect((await service.check()).phase).toBe('available'); expect(install).not.toHaveBeenCalled();
    expect((await service.download()).phase).toBe('ready'); expect(install).not.toHaveBeenCalled();
    const authorize = vi.fn(); expect((await service.install('0.3.0', authorize)).phase).toBe('installing');
    expect(authorize).toHaveBeenCalledTimes(2); expect(verifyFile).toHaveBeenCalledTimes(2); expect(backup).toHaveBeenCalledTimes(1); expect(install).toHaveBeenCalledTimes(1);
    expect(backup.mock.invocationCallOrder[0]).toBeLessThan(install.mock.invocationCallOrder[0]!);
  });
  it('rechaza versiones no autorizadas y operaciones activas sin reiniciar', async () => {
    const { service, gate, install } = fixture(); await service.check(); await service.download();
    await expect(service.install('0.4.0', () => {})).rejects.toThrow('no coincide');
    let resolveOperation!: () => void;
    const pending = gate.run(() => new Promise<void>(resolve => { resolveOperation = resolve; }));
    await expect(service.install('0.3.0', () => {})).rejects.toThrow('operaciones en curso');
    expect(install).not.toHaveBeenCalled(); resolveOperation(); await pending;
    const blocked = fixture({ blocker: () => 'Hay una venta activa' }); await blocked.service.check(); await blocked.service.download();
    await expect(blocked.service.install('0.3.0', () => {})).rejects.toThrow('venta activa'); expect(blocked.install).not.toHaveBeenCalled();
  });
  it('libera mantenimiento y conserva operación local si falla respaldo o no hay internet', async () => {
    const failed = fixture({ backupError: true }); await failed.service.check(); await failed.service.download();
    expect((await failed.service.install('0.3.0', () => {})).phase).toBe('error'); expect(failed.install).not.toHaveBeenCalled();
    await expect(failed.gate.run(async () => 'local works')).resolves.toBe('local works');
    const offline = fixture({ offline: true }); expect((await offline.service.check()).phase).toBe('error');
    await expect(offline.gate.run(async () => 'local works')).resolves.toBe('local works');
    expect((await fixture({ mismatch: true }).service.check()).phase).toBe('error');
  });
  it('no instala ni libera escrituras prematuramente si el motor falla durante el respaldo', async () => {
    const gate = new OperationGate(); const install = vi.fn();
    let onError!: (error: unknown) => void; let finishBackup!: (path: string) => void;
    const service = new UpdateService(config, '0.2.0', 'stable', gate, {
      engine: (_channel, _url, error) => { onError = error; return {
        check: async () => ({ version: release.version, files: [{ url: release.filename, sha512: release.sha512, size: release.size }] }),
        download: async () => '/update.exe', install,
      }; },
      manifest: async () => envelope(), verifyFile: async () => {},
      backup: () => new Promise(resolve => { finishBackup = resolve; }), saveChannel: () => {}, log: () => {},
    });
    await service.check(); await service.download();
    const pending = service.install(release.version, () => {});
    await vi.waitFor(() => expect(finishBackup).toBeTypeOf('function'));
    onError(new Error('installer failure'));
    expect(() => gate.assertWritable()).toThrow('preparando');
    await expect(gate.run(async () => 'write')).rejects.toThrow('preparando');
    finishBackup('/backup.sqlite');
    expect((await pending).phase).toBe('error'); expect(install).not.toHaveBeenCalled();
    expect(() => gate.assertWritable()).not.toThrow();
  });
});
it('respalda una SQLite abierta mediante API online y recupera registros desde la copia', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mesa-update-backup-')); const migrations = loadMigrations(resolve('src/infrastructure/database/migrations'));
  const db = openDatabase(join(directory, 'live.sqlite'), migrations);
  try {
    db.prepare('INSERT INTO settings VALUES(?,?,1,?)').run('proof', JSON.stringify('dato real'), new Date().toISOString());
    const backup = await snapshotBeforeUpdate(db, directory, '0.2.0', '0.3.0');
    const restored = openDatabase(backup, migrations);
    try { expect(restored.prepare("SELECT value_json FROM settings WHERE key='proof'").get()?.value_json).toBe('"dato real"'); expect(restored.pragma('integrity_check', { simple: true })).toBe('ok'); } finally { restored.close(); }
    expect(JSON.parse(await readFile(`${backup}.json`, 'utf8'))).toMatchObject({ from: '0.2.0', to: '0.3.0', schema: 12 });
  } finally { db.close(); await rm(directory, { recursive: true, force: true }); }
});
