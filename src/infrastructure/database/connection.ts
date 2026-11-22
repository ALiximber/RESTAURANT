import { DatabaseSync, backup, type SQLInputValue } from 'node:sqlite';

/** Narrow repository adapter. No third-party native ABI or SQL exposed to renderer. */
export class Connection {
  private readonly raw: DatabaseSync;
  constructor(filename: string) {
    this.raw = new DatabaseSync(filename, { enableForeignKeyConstraints: true, allowExtension: false });
    this.raw.exec('PRAGMA busy_timeout = 5000');
  }
  exec(sql: string): void { this.raw.exec(sql); }
  prepare(sql: string) {
    const statement = this.raw.prepare(sql);
    return {
      get: (...params: SQLInputValue[]) => statement.get(...params),
      all: (...params: SQLInputValue[]) => statement.all(...params),
      run: (...params: SQLInputValue[]) => statement.run(...params),
    };
  }
  pragma(sql: string, options?: { simple: boolean }): unknown {
    const rows = this.raw.prepare(`PRAGMA ${sql}`).all();
    if (options?.simple) return rows[0] ? Object.values(rows[0])[0] : undefined;
    return rows;
  }
  transaction<T>(operation: () => T) {
    const run = (begin: 'BEGIN' | 'BEGIN IMMEDIATE') => {
      this.raw.exec(begin);
      try { const result = operation(); this.raw.exec('COMMIT'); return result; }
      catch (error) { this.raw.exec('ROLLBACK'); throw error; }
    };
    return { immediate: () => run('BEGIN IMMEDIATE'), deferred: () => run('BEGIN') };
  }
  close(): void { this.raw.close(); }
  async backupTo(path: string): Promise<void> { await backup(this.raw, path); }
}
