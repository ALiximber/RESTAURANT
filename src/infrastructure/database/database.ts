import { migrateReceipts } from './receipt-capture';
import { Connection } from './connection';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface Migration { version: number; name: string; sql: string }
export function loadMigrations(directory: string): Migration[] {
  return [{ version: 1, name: 'foundation', sql: readFileSync(join(directory, '001_foundation.sql'), 'utf8') },
    { version: 2, name: 'auth', sql: readFileSync(join(directory, '002_auth.sql'), 'utf8') },
    { version: 3, name: 'updates', sql: readFileSync(join(directory, '003_updates.sql'), 'utf8') },
    { version: 4, name: 'recovery_audit', sql: readFileSync(join(directory, '004_recovery_audit.sql'), 'utf8') },
    { version: 5, name: 'catalog', sql: readFileSync(join(directory, '005_catalog.sql'), 'utf8') },
    { version: 6, name: 'orders', sql: readFileSync(join(directory, '006_orders.sql'), 'utf8') },
    { version: 7, name: 'cash', sql: readFileSync(join(directory, '007_cash.sql'), 'utf8') },
    { version: 8, name:'receipts', sql: readFileSync(join(directory,'008_receipts.sql'),'utf8') },
    {version:9,name:'floor',sql:readFileSync(join(directory,'009_floor.sql'),'utf8')},
    {version:10,name:'preparation',sql:readFileSync(join(directory,'010_preparation.sql'),'utf8')},
    {version:11,name:'kitchen',sql:readFileSync(join(directory,'011_kitchen.sql'),'utf8')},
    {version:12,name:'split',sql:readFileSync(join(directory,'012_split.sql'),'utf8')},
    {version:13,name:'lan',sql:readFileSync(join(directory,'013_lan.sql'),'utf8')}];
}

export function migrate(db: Connection, migrations: Migration[]): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL
  ) STRICT`);
  db.transaction(() => {
    const applied = db.prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version').all() as { version: number; name: string; checksum: string }[];
    if (applied.length > migrations.length) throw new Error('La base pertenece a una versión más reciente de MesaCloud.');
    for (const [index, migration] of migrations.entries()) {
      if (migration.version !== index + 1) throw new Error('Secuencia de migraciones inválida.');
      const checksum = createHash('sha256').update(migration.sql).digest('hex');
      const existing = applied[index];
      if (existing) {
        if (existing.version !== migration.version || existing.name !== migration.name || existing.checksum !== checksum) {
          throw new Error('La migración aplicada fue modificada. No se abrirá la base.');
        }
        continue;
      }
      db.exec(migration.sql);
      if (migration.name === 'receipts' && migration.version === 8) migrateReceipts(db);
      db.prepare('INSERT INTO schema_migrations(version, name, checksum, applied_at) VALUES (?, ?, ?, ?)')
        .run(migration.version, migration.name, checksum, new Date().toISOString());
    }
  }).immediate();
}

export function openDatabase(filename: string, migrations: Migration[]): Connection {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new Connection(filename);
  try {
    db.pragma('foreign_keys = ON');
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');
    db.pragma('trusted_schema = OFF');
    const check = db.pragma('quick_check', { simple: true });
    if (check !== 'ok') throw new Error('La base no superó la comprobación de integridad.');
    migrate(db, migrations);
    db.prepare('INSERT OR IGNORE INTO installation(singleton, id, created_at) VALUES (1, ?, ?)')
      .run(randomUUID(), new Date().toISOString());
    return db;
  } catch (error) { db.close(); throw error; }
}
