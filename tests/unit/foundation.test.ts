import { openAppDatabase } from '../../src/infrastructure/database/open-app-database';
import { readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDatabase, loadMigrations, migrate } from '../../src/infrastructure/database/database';
import { Connection } from '../../src/infrastructure/database/connection';
import { FoundationService } from '../../src/application/foundation-service';
import { restaurantInputSchema } from '../../src/shared/contracts';
import { isTrustedSender, safeResult } from '../../src/electron/security';
import { parsePesos, sumCents } from '../../src/domain/money';

const migrations = loadMigrations(resolve('src/infrastructure/database/migrations'));
const valid = { name: 'La Mesa de Prueba', address: 'Calle 10', phone: '55 1234 5678', timezone: 'America/Mexico_City', expectedVersion: 0 } as const;
let directory: string;
let connections: Connection[];
function open(filename = join(directory, 'data', 'test.sqlite')) {
  const db = openDatabase(filename, migrations); connections.push(db); return db;
}
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'mesacloud-unit-')); connections = []; });
afterEach(() => { for (const db of connections) db.close(); rmSync(directory, { recursive: true, force: true }); });

describe('migraciones y persistencia real de SQLite', () => {
  it('crea una base vacía, habilita WAL y mantiene una identidad estable al reiniciar', () => {
    let db = open();
    let service = new FoundationService(db, 'test', '0.1.0');
    const before = service.getStatus();
    expect(before).toMatchObject({ restaurant: null, schemaVersion: 12, integrity: 'ok', journalMode: 'wal', networkEnabled: false });
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('synchronous', { simple: true })).toBe(2);
    const saved = service.saveRestaurant(valid, 'test-actor');
    db.close(); connections.pop();
    db = open(); service = new FoundationService(db, 'test', '0.1.0');
    expect(service.getStatus().installationId).toBe(before.installationId);
    expect(service.getStatus().restaurant).toEqual(saved);
    expect(db.prepare('SELECT * FROM schema_migrations').all()).toHaveLength(12);
  });

  it('guarda configuración, auditoría y evento en la misma transacción', () => {
    const db = open(); const service = new FoundationService(db, 'test', '0.1.0');
    const saved = service.saveRestaurant(valid, 'test-actor');
    expect(saved).toMatchObject({ name: valid.name, version: 1, currency: 'MXN' });
    const audit = db.prepare('SELECT * FROM audit_log').all();
    const outbox = db.prepare('SELECT * FROM sync_outbox').all();
    expect(audit).toHaveLength(1); expect(outbox).toHaveLength(1);
    expect(JSON.parse(String(outbox[0]?.payload_json))).toEqual(saved);
  });

  it('revierte todos los cambios si falla la publicación en outbox', () => {
    const db = open(); const service = new FoundationService(db, 'test', '0.1.0');
    db.exec(`CREATE TRIGGER reject_outbox BEFORE INSERT ON sync_outbox BEGIN SELECT RAISE(ABORT, 'injected failure'); END`);
    expect(() => service.saveRestaurant(valid, 'test-actor')).toThrow('injected failure');
    expect(service.getStatus().restaurant).toBeNull();
    expect(db.prepare('SELECT * FROM audit_log').all()).toHaveLength(0);
  });

  it('rechaza escrituras obsoletas desde dos conexiones sin perder cambios', () => {
    const first = new FoundationService(open(), 'test', '0.1.0');
    const second = new FoundationService(open(), 'test', '0.1.0');
    first.saveRestaurant(valid, 'test-actor');
    expect(() => second.saveRestaurant({ ...valid, name: 'Cambio obsoleto' }, 'test-actor')).toThrow('otra ventana');
    second.saveRestaurant({ ...valid, name: 'Cambio vigente', expectedVersion: 1 }, 'test-actor');
    expect(first.getStatus().restaurant).toMatchObject({ name: 'Cambio vigente', version: 2 });
  });

  it('no interpola datos del restaurante dentro de SQL', () => {
    const db = open(); const service = new FoundationService(db, 'test', '0.1.0');
    const name = "Mesa'); DROP TABLE restaurant; --";
    service.saveRestaurant({ ...valid, name }, 'test-actor');
    expect(service.getStatus().restaurant?.name).toBe(name);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  });

  it('rechaza cambios en migraciones ya aplicadas', () => {
    const db = open();
    expect(() => migrate(db, [{ ...migrations[0]!, sql: `${migrations[0]!.sql}\n-- changed` }, ...migrations.slice(1)])).toThrow('modificada');
  });

  it('respalda y verifica el esquema 4 antes de migrar un perfil al catálogo', async () => {
    const path = join(directory,'previous.sqlite');
    const legacy = openDatabase(path,migrations.slice(0,4));
    const saved = new FoundationService(legacy,path,'0.2.1').saveRestaurant(valid,'legacy');
    legacy.close();
    const next = await openAppDatabase(path,migrations,directory,'0.3.0-alpha.1'); connections.push(next);
    expect(next.prepare('SELECT id FROM restaurant').get()?.id).toBe(saved.id);
    expect(next.prepare('SELECT count(*) AS n FROM product').get()?.n).toBe(0);
    const folder = join(directory,'backups','updates');
    const manifest = readdirSync(folder).find(file=>file.endsWith('.sqlite.json'))!;
    expect(JSON.parse(readFileSync(join(folder,manifest),'utf8')).schema).toBe(4);
    const backup = new Connection(join(folder,manifest.slice(0,-5))); connections.push(backup);
    expect(backup.prepare('SELECT id FROM restaurant').get()?.id).toBe(saved.id);
    expect(backup.prepare('SELECT max(version) AS n FROM schema_migrations').get()?.n).toBe(4);
  });

  it('migra el catálogo 3.1 con respaldo y protege un pedido entre dos conexiones', async () => {
    const filename = join(directory, 'catalog.sqlite');
    const old = openDatabase(filename, migrations.slice(0, 5));
    const actorId = crypto.randomUUID(),
      category = crypto.randomUUID(),
      product = crypto.randomUUID();
    try {
      new FoundationService(old, filename, '0.3.0-alpha.1').saveRestaurant(
        { ...valid, taxBps: 1600, taxIncluded: false },
        actorId,
      );
      old
        .prepare(
          "INSERT INTO app_user(id,username,display_name,password_hash,role_id,created_at,updated_at) VALUES(?,'ana','Ana','fixture','owner','now','now')",
        )
        .run(actorId);
      old.prepare("INSERT INTO category VALUES(?,'Comida','🌮',0,1,1,?)").run(category, actorId);
      old
        .prepare("INSERT INTO product VALUES(?,?,'Taco','','T01',1000,NULL,1,1,'[]','[]','now','now',?,1)")
        .run(product, category, actorId);
    } finally {
      old.close();
    }
    const upgraded = await openAppDatabase(filename, migrations, directory, '0.3.0-alpha.2');
    connections.push(upgraded);
    const folder = join(directory, 'backups', 'updates');
    const snapshot = new Connection(
      join(folder, readdirSync(folder).find((file) => file.endsWith('.sqlite'))!),
    );
    connections.push(snapshot);
    expect(snapshot.prepare('SELECT max(version) AS n FROM schema_migrations').get()?.n).toBe(5);
    expect(snapshot.prepare('SELECT sku,price FROM product').get()).toMatchObject({
      sku: 'T01',
      price: 1000,
    });
    const actor = {
      user: {
        id: actorId,
        displayName: 'Ana',
        username: 'ana',
        role: 'owner',
        active: true,
        version: 1,
        mustChangePassword: false,
      },
      permissions: ['orders.work', 'orders.supervise'],
      expiresAt: '',
    } as const;
    const identity = { ...actor, permissions: [...actor.permissions] };
    const first = new FoundationService(upgraded, filename, 'alpha').orders;
    const second = new FoundationService(open(filename), filename, 'alpha').orders;
    const create = {
      id: crypto.randomUUID(),
      requestId: crypto.randomUUID(),
      version: 0,
      action: { type: 'add', productId: product, productVersion: 1, variant: null, extras: [] },
    };
    const order = first.execute(create, identity);
    expect(order).toMatchObject({ total: 1160, folio: 1, version: 1 });
    expect(second.execute(create, identity)).toEqual(order);
    const edit = {
      id: order.id,
      requestId: crypto.randomUUID(),
      version: 1,
      action: { type: 'note', note: 'Para llevar' },
    };
    first.execute(edit, identity);
    expect(() =>
      second.execute(
        { ...edit, requestId: crypto.randomUUID(), action: { type: 'note', note: 'Mesa 2' } },
        identity,
      ),
    ).toThrow('cambió');
    expect(second.read(order.id, identity)).toMatchObject({ note: 'Para llevar', total: 1160, version: 2 });
  });

  it('interrumpe la migración cuando no puede crear el respaldo', async () => {
    const path = join(directory,'previous.sqlite');
    openDatabase(path,migrations.slice(0,4)).close();
    writeFileSync(join(directory,'backups'),'obstáculo de prueba');
    await expect(openAppDatabase(path,migrations,directory,'3.1')).rejects.toThrow();
    const original = new Connection(path); connections.push(original);
    expect(original.prepare('SELECT max(version) AS n FROM schema_migrations').get()?.n).toBe(4);
  });

  it('rechaza una base creada por una versión posterior', () => {
    const db = open();
    db.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?, ?)').run(migrations.length + 1, 'future', 'future', new Date().toISOString());
    expect(() => migrate(db, migrations)).toThrow('más reciente');
  });

  it('revierte una migración inválida completa', () => {
    const db = open();
    expect(() => migrate(db, [...migrations, { version: migrations.length+1, name: 'invalid', sql: 'CREATE TABLE should_rollback(id TEXT); INVALID SQL;' }])).toThrow();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='should_rollback'").get()).toBeUndefined();
    expect(db.prepare('SELECT * FROM schema_migrations').all()).toHaveLength(12);
  });

  it('no reemplaza un archivo corrupto con una base vacía', () => {
    const path = join(directory, 'broken.sqlite');
    const original = Buffer.from('archivo corrupto de prueba'); writeFileSync(path, original);
    expect(() => open(path)).toThrow();
    expect(readFileSync(path)).toEqual(original);
  });

  it('valida las entradas antes de guardar y limita longitudes', () => {
    const db = open(); const service = new FoundationService(db, 'test', '0.1.0');
    for (const input of [null, {}, { ...valid, name: '' }, { ...valid, name: 'a'.repeat(101) }, { ...valid, expectedVersion: -1 }, { ...valid, timezone: 'bad' }, { ...valid, unexpected: 'field' }]) {
      expect(() => service.saveRestaurant(input, 'test-actor')).toThrow();
    }
    expect(service.getStatus().restaurant).toBeNull();
    expect(restaurantInputSchema.parse({ ...valid, name: '  Mi café  ' }).name).toBe('Mi café');
  });
});

describe('frontera de seguridad IPC', () => {
  const trusted = 'file:///C:/MesaCloud/dist/renderer/index.html';
  it('solo acepta el documento exacto de la ventana principal', () => {
    expect(isTrustedSender(trusted, trusted, true)).toBe(true);
    expect(isTrustedSender(`${trusted}#home`, trusted, true)).toBe(true);
    for (const untrusted of ['https://example.org/', 'file:///C:/MesaCloud/other.html', `${trusted}?attack=1`, 'not a url']) {
      expect(isTrustedSender(untrusted, trusted, true)).toBe(false);
    }
    expect(isTrustedSender(trusted, trusted, false)).toBe(false);
  });
  it('oculta detalles internos de errores al renderer y registra el diagnóstico', () => {
    const logs: unknown[] = [];
    const result = safeResult(() => { throw new Error('secret path'); }, error => logs.push(error));
    expect(result.ok).toBe(false); expect(JSON.stringify(result)).not.toContain('secret path'); expect(logs).toHaveLength(1);
    expect(safeResult(() => restaurantInputSchema.parse(null), () => {})).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
  });
});

describe('base de importes exactos', () => {
  it('convierte texto a centavos sin sumar fracciones binarias', () => {
    expect(parsePesos('0.10')).toBe(10); expect(parsePesos('89.5')).toBe(8950);
    expect(sumCents([parsePesos('0.10'), parsePesos('0.20')])).toBe(30);
  });
  it('rechaza precisión excesiva, negativos, notación exponencial y desbordamientos', () => {
    for (const value of ['1.005', '-5', '1e3', 'NaN', '1,20', '', '99999999999']) expect(() => parsePesos(value)).toThrow();
    expect(() => sumCents([Number.MAX_SAFE_INTEGER, 1])).toThrow();
    expect(() => sumCents([0.5])).toThrow();
  });
});
