import { existsSync } from 'node:fs';
import { Connection } from './connection';
import { openDatabase, type Migration } from './database';
import { snapshotBeforeUpdate } from '../updates/backup';

export async function openAppDatabase(
  path: string,
  migrations: Migration[],
  profile: string,
  version: string,
) {
  if (existsSync(path)) {
    const current = new Connection(path);
    try {
      const tracked = current
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'")
        .get();
      if (tracked) {
        const schema = Number(current.prepare('SELECT max(version) AS n FROM schema_migrations').get()?.n);
        if (schema > 0 && schema < migrations.length)
          await snapshotBeforeUpdate(current, profile, 'schema-' + schema, version);
      }
    } finally {
      current.close();
    }
  }
  return openDatabase(path, migrations);
}
