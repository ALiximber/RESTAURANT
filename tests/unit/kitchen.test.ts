import { beforeEach, afterEach, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { buildSync } from 'esbuild';
import { FoundationService } from '../../src/application/foundation-service';
import { openDatabase, loadMigrations } from '../../src/infrastructure/database/database';
import { openAppDatabase } from '../../src/infrastructure/database/open-app-database';
import type { Connection } from '../../src/infrastructure/database/connection';
import type { Identity, Role, Permission } from '../../src/shared/auth';
import {
  minutesSince,
  urgency,
  isNewArrival,
  type KitchenConfig,
  type BoardQuery,
} from '../../src/shared/kitchen';
import type { PrepAction } from '../../src/shared/preparation';
const migrations = loadMigrations(resolve('src/infrastructure/database/migrations')),
  uuid = randomUUID;
let dir: string,
  file: string,
  db: Connection,
  app: FoundationService,
  owner: Identity,
  cook: Identity,
  waiter: Identity,
  cashier: Identity,
  cat: string,
  product: string,
  id: string;
function identity(role: Role) {
  const id = uuid();
  db.prepare(
    "INSERT INTO app_user(id,username,display_name,password_hash,role_id,created_at,updated_at) VALUES(?,?,?,'fixture',?,'now','now')",
  ).run(id, id, role, role);
  return {
    user: {
      id,
      username: id,
      displayName: role,
      role,
      active: true,
      mustChangePassword: false,
      version: 1,
    },
    expiresAt: '',
    permissions: db
      .prepare('SELECT permission_id FROM role_permission WHERE role_id=?')
      .all(role)
      .map((r) => r.permission_id as Permission),
  };
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mesa-kds-'));
  file = join(dir, 'review.sqlite');
  db = openDatabase(file, migrations);
  app = new FoundationService(db, file, 'review');
  owner = identity('owner');
  cook = identity('cook');
  waiter = identity('waiter');
  cashier = identity('cashier');
  cat = uuid();
  product = uuid();
  id = uuid();
  app.saveRestaurant(
    { name: 'Restaurante', address: '', phone: '', timezone: 'America/Mexico_City', expectedVersion: 0 },
    owner.user.id,
  );
  app.catalog.saveCategory(
    { id: cat, name: 'Comida', version: 0, active: true, position: 0, icon: '🌮' },
    owner.user.id,
  );
  app.catalog.saveProduct(
    {
      id: product,
      categoryId: cat,
      name: 'Taco',
      sku: 'T',
      version: 0,
      active: true,
      available: true,
      description: '',
      price: 5000,
      variants: [],
      extras: [],
      image: null,
    },
    owner.user.id,
  );
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
const board = (q: Partial<BoardQuery> = {}, user = cook) =>
  app.kitchen.board({ station: 'all', state: 'active', page: 0, ...q }, user);
const config = (action: KitchenConfig['action']) =>
  app.kitchen.configure({ version: board().version, requestId: uuid(), action }, owner);
const prep = (action: PrepAction, user = cook, key = uuid()) =>
  app.preparation.write({ action, requestId: key }, user);
function add() {
  const version = Number(db.prepare('SELECT version FROM local_order WHERE id=?').get(id)?.version ?? 0);
  return app.orders.execute(
    {
      id,
      requestId: uuid(),
      version,
      action: { type: 'add', productId: product, productVersion: 1, variant: null, extras: [] },
    },
    waiter,
  );
}
const send = () => prep({ type: 'send', orderId: id, version: app.orders.read(id, owner).version }, waiter);
it('calcula tiempos desde marcas persistidas y avisa solo al avanzar el cursor de recepción', () => {
  const at = '2026-01-01T06:00:00Z',
    start = Date.parse(at);
  expect(minutesSince(at, start - 300)).toBe(0);
  expect([9, 10, 19, 20].map((n) => urgency(minutesSince(at, start + n * 60000), 10, 20))).toEqual([
    'En tiempo',
    'Advertencia',
    'Advertencia',
    'Retraso',
  ]);
  expect([isNewArrival(null, 15), isNewArrival(15, 15), isNewArrival(15, 16)]).toEqual([
    false,
    false,
    true,
  ]);
  expect(() => config({ type: 'time', warn: 15, late: 10 })).toThrow();
  config({ type: 'time', warn: 2, late: 8 });
  expect(board()).toMatchObject({ warn: 2, late: 8 });
  expect(() =>
    app.kitchen.configure(
      { requestId: uuid(), version: 1, action: { type: 'time', warn: 3, late: 9 } },
      owner,
    ),
  ).toThrow('cambió');
});
it('conserva los avisos del equipo al reabrir y descarta cambios obsoletos', () => {
  const cmd = { kind: 'sound', enabled: true, version: 1 };
  expect(() => app.kitchen.setAlerts(cmd, cashier)).toThrow('permiso');
  app.kitchen.setAlerts(cmd, cook);
  app.kitchen.setAlerts(cmd, cook);
  expect(board().alerts).toEqual({ sound: true, visual: true, version: 2 });
  expect(() => app.kitchen.setAlerts({ kind: 'visual', enabled: false, version: 1 }, cook)).toThrow(
    'cambiaron',
  );
  db.close();
  db = openDatabase(file, migrations);
  app = new FoundationService(db, file, 'review');
  expect(board().alerts).toEqual({ sound: true, visual: true, version: 2 });
  expect(db.prepare("SELECT count(*) n FROM audit_log WHERE action='kitchen.alerts'").get()?.n).toBe(1);
});
it('mantiene la estación por envío con prioridad del producto, vuelta a categoría y líneas sin asignar', () => {
  const a = uuid(),
    b = uuid();
  add();
  send();
  config({ type: 'station', id: a, name: 'Caliente' });
  config({ type: 'station', id: b, name: 'Barra' });
  config({ type: 'route', kind: 'category', id: cat, station: a });
  add();
  send();
  config({ type: 'route', kind: 'product', id: product, station: b });
  add();
  send();
  config({ type: 'route', kind: 'product', id: product, station: null });
  add();
  send();
  expect(board({ station: a }).tickets.map((t) => t.seq)).toEqual([2, 4]);
  expect(board({ station: b }).tickets.map((t) => t.seq)).toEqual([3]);
  expect(board({ station: 'none' }).tickets.map((t) => t.seq)).toEqual([1]);
  expect(board().tickets.flatMap((t) => t.lines)).toHaveLength(4);
  const first = board({ station: a }).tickets[0]!.lines[0]!;
  expect(() => db.prepare('UPDATE prep_line SET station_id=? WHERE id=?').run(b, first.id)).toThrow();
  expect(() =>
    app.kitchen.configure(
      { requestId: uuid(), version: board().version, action: { type: 'time', warn: 1, late: 2 } },
      cook,
    ),
  ).toThrow('permiso');
  expect(() => board({}, waiter)).toThrow('permiso');
  expect(() => board({}, cashier)).toThrow('permiso');
  expect(app.kitchen.summary(id, cashier)).toEqual([{ state: 'waiting', units: 4 }]);
  expect(() => app.kitchen.summary(id, identity('waiter'))).toThrow();
});
it('publica después del commit, revierte el grupo completo al fallar una línea y conserva las finanzas', () => {
  const events: (string | undefined)[] = [];
  const see = app.changes.subscribe((order) => events.push(order));
  add();
  const original = add(),
    cmd = { type: 'send', orderId: id, version: original.version } as const,
    key = uuid();
  db.exec(
    "CREATE TRIGGER fail_event BEFORE INSERT ON audit_log WHEN NEW.action='prep.send' BEGIN SELECT RAISE(ABORT,'fallo inducido'); END",
  );
  expect(() => prep(cmd, waiter, key)).toThrow();
  expect(events).toEqual([]);
  expect(board().tickets).toEqual([]);
  db.exec('DROP TRIGGER fail_event');
  prep(cmd, waiter, key);
  prep(cmd, waiter, key);
  expect(events).toEqual([id]);
  const batch = board().tickets[0]!,
    items = batch.lines.map((l) => ({ lineId: l.id, version: l.version }));
  const group = { type: 'group', batchId: batch.id, target: 'cooking', items } as const;
  expect(() => prep({ ...group, items: [items[0]!, { ...items[1]!, version: 99 }] })).toThrow();
  expect(events).toEqual([id]);
  expect(board().tickets[0]!.lines.every((l) => l.state === 'waiting' && l.version === 1)).toBe(true);
  expect(() => prep(group, waiter)).toThrow();
  prep(group);
  expect(events).toEqual([id, id]);
  const one = batch.lines[0]!;
  prep({ type: 'advance', lineId: one.id, version: 2, target: 'ready' });
  expect(board({ state: 'ready' }).tickets[0]).toMatchObject({ finished: 1, units: 2 });
  prep({ type: 'request', lineId: items[1]!.lineId, version: 2, reason: 'Cambiar instrucciones' }, waiter);
  prep(
    { type: 'amend', lineId: items[1]!.lineId, version: 3, note: 'Sin salsa', reason: 'Autorizado' },
    owner,
  );
  prep(
    { type: 'cancel', lineId: items[1]!.lineId, version: 4, deduct: false, reason: 'Cambio de cliente' },
    owner,
  );
  expect(board({ state: 'cancelled' }).tickets[0]!.lines[0]).toMatchObject({
    note: 'Sin salsa',
    snapshot: { note: '' },
  });
  expect(() => prep({ type: 'advance', lineId: one.id, version: 3, target: 'delivered' }, cook)).toThrow(
    'permiso',
  );
  prep({ type: 'advance', lineId: one.id, version: 3, target: 'delivered' }, waiter);
  expect(board().tickets).toEqual([]);
  expect(board({ state: 'all' }).tickets[0]!.ended).toBeTruthy();
  expect(app.orders.read(id, owner)).toEqual(original);
  expect(db.prepare('SELECT count(*) n FROM cash_entry').get()?.n).toBe(0);
  see();
});
it('el traslado mantiene la misma tarjeta, el origen del servicio y el responsable actual', () => {
  const areaId = uuid(),
    from = uuid(),
    to = uuid();
  const floor = (action: unknown) => app.floor.write({ requestId: uuid(), action }, owner);
  floor({
    type: 'area',
    id: areaId,
    version: 0,
    name: 'Patio',
    description: '',
    position: 0,
    active: true,
  });
  for (const [tid, name] of [
    [from, 'Uno'],
    [to, 'Dos'],
  ])
    floor({
      type: 'table',
      id: tid,
      name,
      version: 0,
      areaId,
      capacity: 4,
      position: 1,
      active: true,
      outOfService: false,
    });
  floor({ type: 'open', id: from, version: 1, guests: 2, waiterId: waiter.user.id, folio: null });
  id = app.floor.plan(owner).tables.find((t) => t.id === from)!.orderId!;
  add();
  send();
  const original = board().tickets[0]!;
  floor({ type: 'move', id: from, version: 2, destination: to, destinationVersion: 1 });
  expect(board().tickets).toHaveLength(1);
  expect(board().tickets[0]).toMatchObject({
    id: original.id,
    area: 'Patio',
    tableName: 'Uno',
    currentTable: 'Dos',
    waiter: waiter.user.displayName,
    lines: original.lines,
  });
});
it('dos procesos de cocina compiten por la misma versión y solo uno confirma el cambio', async () => {
  add();
  send();
  const line = board().tickets[0]!.lines[0]!,
    worker = join(dir, 'worker.cjs');
  buildSync({
    platform: 'node',
    format: 'cjs',
    bundle: true,
    outfile: worker,
    stdin: {
      resolveDir: resolve('.'),
      contents: `
 import {Connection} from './src/infrastructure/database/connection';import {FoundationService} from './src/application/foundation-service';
 const db=new Connection(process.argv[2]),service=new FoundationService(db,'test','test');process.once('message',({cmd,user})=>{let result;try{service.preparation.write(cmd,user);result='ok';}catch(e){result=e.code;}db.close();process.send(result,()=>process.disconnect());});process.send('ready');`,
    },
  });
  const children = [0, 1].map(() =>
    fork(worker, [file], {
      execArgv: [],
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    }),
  );
  try {
    await Promise.all(children.map((c) => once(c, 'message')));
    const results = children.map((c) => once(c, 'message')),
      exits = children.map((c) => once(c, 'exit'));
    for (const c of children)
      c.send({
        user: cook,
        cmd: {
          requestId: uuid(),
          action: { type: 'advance', target: 'cooking', lineId: line.id, version: 1 },
        },
      });
    expect((await Promise.all(results)).map((r) => r[0]).sort()).toEqual(['CONFLICT', 'ok']);
    await Promise.all(exits);
    expect(board().tickets[0]!.lines[0]!.version).toBe(2);
    expect(app.preparation.events({ lineId: line.id, page: 0 }, cook)).toHaveLength(2);
  } finally {
    for (const c of children) if (c.exitCode === null) c.kill();
  }
}, 20000);
it('migra el esquema 10 con preparación en curso y conserva la hora y el historial al reabrir', async () => {
  const legacy = join(dir, 'alpha2.sqlite'),
    old = openDatabase(legacy, migrations.slice(0, 10)),
    batch = uuid(),
    line = uuid(),
    at = '2026-01-16T10:00:00.000Z',
    started = '2026-01-16T10:03:12.000Z';
  try {
    old
      .prepare(
        "INSERT INTO app_user(id,username,display_name,password_hash,role_id,created_at,updated_at) VALUES(?,'cocina','Cocina','fixture','cook',?,?)",
      )
      .run(cook.user.id, at, at);
    old
      .prepare(
        "INSERT INTO local_order(folio,id,employee_id,employee,created,updated,version,state,note,lines,rate,included,discount_bps,subtotal,discount,tax,total) VALUES(7,? ,?,'Cocina',?,?,1,'open','','[]',0,1,0,0,0,0,0)",
      )
      .run(id, cook.user.id, at, at);
    old
      .prepare("INSERT INTO prep_batch VALUES(?,?,1,1,?,?,'Cocina',NULL,NULL,'')")
      .run(batch, id, at, cook.user.id);
    old
      .prepare(
        "INSERT INTO prep_line(id,batch_id,source,quantity,snapshot,note,state,version) VALUES(?,?,?,1,?,'','cooking',2)",
      )
      .run(
        line,
        batch,
        uuid(),
        JSON.stringify({ productId: product, sku: 'T', name: 'Taco', variant: null, extras: [], note: '' }),
      );
    for (const [kind, time, to] of [
      ['send', at, 'waiting'],
      ['advance', started, 'cooking'],
    ])
      old
        .prepare("INSERT INTO prep_event VALUES(?,?,?,?,'Cocina',?,?)")
        .run(uuid(), line, time!, cook.user.id, kind!, JSON.stringify({ to }));
  } finally {
    old.close();
  }
  for (let i = 0; i < 2; i++) {
    const upgraded = await openAppDatabase(legacy, migrations, dir, '0.4.0-alpha.3');
    try {
      const service = new FoundationService(upgraded, legacy, 'test');
      const result = service.kitchen.board({ station: 'none', state: 'active', page: 0 }, cook);
      expect(result.tickets).toHaveLength(1);
      expect(result.tickets[0]).toMatchObject({
        id: batch,
        opened: at,
        lines: [{ id: line, state: 'cooking', since: started, version: 2 }],
      });
      expect(service.preparation.events({ lineId: line, page: 0 }, cook)).toHaveLength(2);
    } finally {
      upgraded.close();
    }
  }
  const folder = join(dir, 'backups', 'updates'),
    backup = openDatabase(
      join(folder, readdirSync(folder).find((f) => f.endsWith('.sqlite'))!),
      migrations.slice(0, 10),
    );
  try {
    expect(backup.prepare('SELECT state FROM prep_line WHERE id=?').get(line)?.state).toBe('cooking');
  } finally {
    backup.close();
  }
});
