import { app, session } from 'electron';
import { NsisUpdater } from 'electron-updater';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Connection } from '../infrastructure/database/connection';
import { disabledConfig, validateConfig, fetchManifest, verifyInstaller, verifyAuthenticode } from '../infrastructure/updates/trust';
import { snapshotBeforeUpdate } from '../infrastructure/updates/backup';
import { UpdateService } from '../application/update-service';
import type { OperationGate } from '../application/operation-gate';
import { updateChannelSchema } from '../shared/updates';

export function createUpdates(db: Connection, gate: OperationGate, testProfile: boolean, log: (error: unknown) => void) {
  let config = disabledConfig;
  const testFile = process.argv.find(arg => arg.startsWith('--mesacloud-update-test-config='))?.slice('--mesacloud-update-test-config='.length);
  try {
    // Test feeds cannot be enabled in a normal release, even with a crafted CLI argument.
    const path = testFile && testProfile && /^\d+\.\d+\.\d+-test\.\d+$/.test(app.getVersion()) ? testFile : join(__dirname, '../config/updates.json');
    config = validateConfig(JSON.parse(readFileSync(path, 'utf8')), app.getVersion(), testProfile);
    if (!app.isPackaged) config = disabledConfig;
  } catch (error) { log(error); }
  const stored = db.prepare("SELECT value_json FROM settings WHERE key='update_channel'").get();
  const parsedChannel = updateChannelSchema.safeParse(stored ? JSON.parse(String(stored.value_json)) : config.defaultChannel);
  const channel = parsedChannel.success ? parsedChannel.data : config.defaultChannel;
  const userData = app.getPath('userData');
  if (config.enabled) {
    const origins = new Set(Object.values(config.feeds).map(url => new URL(url).origin));
    session.fromPartition('electron-updater', { cache: false }).webRequest.onBeforeRequest((details, callback) => {
      try { callback({ cancel: !origins.has(new URL(details.url).origin) }); } catch { callback({ cancel: true }); }
    });
  }
  const service = new UpdateService(config, app.getVersion(), channel, gate, {
    log, manifest: fetchManifest,
    saveChannel: (value, actorId) => db.transaction(() => {
      const now = new Date().toISOString();
      db.prepare("INSERT INTO settings(key,value_json,version,updated_at) VALUES('update_channel',?,1,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,version=version+1,updated_at=excluded.updated_at").run(JSON.stringify(value), now);
      db.prepare("INSERT INTO audit_log(id,actor_id,action,entity_type,entity_id,detail_json,created_at) VALUES(?,?,'updates.channel_changed','installation','local',?,?)").run(randomUUID(), actorId, JSON.stringify({ channel: value }), now);
    }).immediate(),
    verifyFile: async (path, release) => { await verifyInstaller(path, release); if (config.mode === 'production') await verifyAuthenticode(path, config.publisherSubjects); },
    backup: version => snapshotBeforeUpdate(db, userData, app.getVersion(), version),
    engine: (selected, url, onError) => {
      const providerChannel = selected === 'stable' ? 'latest' : 'beta';
      const updater = new NsisUpdater({ provider: 'generic', url, channel: providerChannel });
      updater.autoDownload = false; updater.autoInstallOnAppQuit = false; updater.autoRunAppAfterInstall = config.mode !== 'local-test';
      updater.channel = providerChannel; updater.allowPrerelease = selected === 'beta'; updater.allowDowngrade = false;
      updater.disableWebInstaller = true; updater.disableDifferentialDownload = true;
      updater.logger = { info: () => {}, warn: value => log(new Error(String(value))), error: value => log(value), debug: () => {} };
      const directory = join(userData, 'updates'); mkdirSync(directory, { recursive: true });
      const providerPath = join(directory, 'provider.json');
      writeFileSync(providerPath, JSON.stringify({ provider: 'generic', url, channel: providerChannel, publisherName: config.publisherSubjects.length ? config.publisherSubjects : ['MesaCloud local test'], updaterCacheDirName: config.mode === 'local-test' ? `mesa-update-test-${basename(userData)}` : 'mesacloud-local-updater' }));
      updater.updateConfigPath = providerPath;
      updater.verifyUpdateCodeSignature = async (_subjects, path) => {
        try { if (config.mode === 'production') await verifyAuthenticode(path, config.publisherSubjects); return null; }
        catch { return 'Firma Authenticode inválida o no verificable.'; }
      };
      updater.on('error', onError);
      return {
        check: async () => (await updater.checkForUpdates())?.updateInfo ?? null,
        download: async progress => {
          updater.on('download-progress', info => progress(info.percent));
          const files = await updater.downloadUpdate(); if (!files[0]) throw new Error('No se recibió instalador.'); return files[0];
        },
        install: () => updater.quitAndInstall(config.mode === 'local-test', config.mode !== 'local-test'),
      };
    },
  });
  const check = () => { if (config.enabled) void service.check().catch(log); };
  const initial = setTimeout(check, 20000); initial.unref();
  const periodic = setInterval(check, 6 * 60 * 60 * 1000); periodic.unref();
  return { service, stop: () => { clearTimeout(initial); clearInterval(periodic); } };
}
