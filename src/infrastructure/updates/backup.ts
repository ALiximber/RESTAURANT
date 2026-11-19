import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { Connection } from '../database/connection';
import { fileDigest } from './trust';

export async function snapshotBeforeUpdate(db: Connection, userData: string, from: string, to: string): Promise<string> {
  const directory = join(userData, 'backups', 'updates'); await mkdir(directory, { recursive: true });
  const path = join(directory, `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}.sqlite`);
  await db.backupTo(path);
  const check = new DatabaseSync(path, { readOnly: true, allowExtension: false });
  try {
    if (check.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') throw new Error('El respaldo previo no superó la validación de integridad.');
    if (check.prepare('PRAGMA foreign_key_check').all().length) throw new Error('El respaldo tiene relaciones inválidas.');
    const schema = check.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()?.version;
    await writeFile(`${path}.json`, JSON.stringify({ from, to, schema, sha256: await fileDigest(path, 'sha256'), createdAt: new Date().toISOString() }, null, 2), { flag: 'wx' });
  } finally { check.close(); }
  return path;
}
