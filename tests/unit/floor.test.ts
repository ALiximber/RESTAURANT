import { afterEach, beforeEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { buildSync } from 'esbuild';
import { FoundationService } from '../../src/application/foundation-service';
import { loadMigrations, openDatabase } from '../../src/infrastructure/database/database';
import { openAppDatabase } from '../../src/infrastructure/database/open-app-database';
import type { Connection } from '../../src/infrastructure/database/connection';
import type { Identity, Role, Permission } from '../../src/shared/auth';
import type { PrepAction } from '../../src/shared/preparation';
import type { Action } from '../../src/shared/orders';
import type { FloorAction } from '../../src/shared/floor';
const migrations = loadMigrations(resolve('src/infrastructure/database/migrations'));
let dir: string,
  path: string,
  db: Connection,
  api: FoundationService,
  owner: Identity,
  waiter: Identity,
  other: Identity,
  cashier: Identity;
const areaId = randomUUID(),
  tableId = randomUUID(),
  productId = randomUUID(),
  cat = randomUUID();
function identity(role: Role): Identity {
  const id = randomUUID(),
    label = role + id.slice(0, 6);
  db.prepare(
    "INSERT INTO app_user(id,username,display_name,password_hash,role_id,created_at,updated_at) VALUES(?,?,?,'fixture',?,'now','now')",
  ).run(id, label, label, role);
  const permissions = db
    .prepare('SELECT permission_id p FROM role_permission WHERE role_id=?')
    .all(role)
    .map((p) => p.p as Permission);
  return {
    user: {
      id,
      displayName: label,
      username: label,
      role,
      active: true,
      version: 1,
      mustChangePassword: false,
    },
    expiresAt: '',
    permissions,
  };
}
const area = {
  type: 'area',
  id: areaId,
  name: 'Terraza',
  description: 'Exterior',
  position: 2,
  active: true,
  version: 0,
} as const;
const table = {
  type: 'table',
  id: tableId,
  areaId,
  name: 'Mesa 1',
  capacity: 4,
  position: 3,
  outOfService: false,
  active: true,
  version: 0,
} as const;
const send = (action: FloorAction, actor = owner) =>
  api.floor.write({ requestId: randomUUID(), action }, actor);
function configure() {
  send(area);
  send(table);
}
const seat = () =>
  ({ type: 'open', id: tableId, version: 1, waiterId: waiter.user.id, guests: 3, folio: null }) as const;
const add = { type: 'add', productId, productVersion: 1, variant: null, extras: [] } as const;
const current = () => api.floor.plan(owner).tables[0]!;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mesa-floor-'));
  path = join(dir, 'test.sqlite');
  db = openDatabase(path, migrations);
  api = new FoundationService(db, path, 'test');
  owner = identity('owner');
  waiter = identity('waiter');
  other = identity('waiter');
  cashier = identity('cashier');
  api.saveRestaurant(
    {
      name: 'Local',
      address: '',
      phone: '',
      timezone: 'America/Mexico_City',
      expectedVersion: 0,
      taxIncluded: false,
      taxBps: 1600,
    },
    owner.user.id,
  );
  api.catalog.saveCategory(
    { id: cat, name: 'Especiales', icon: '🌮', position: 0, active: true, version: 0 },
    owner.user.id,
  );
  api.catalog.saveProduct(
    {
      id: productId,
      categoryId: cat,
      name: 'Comida',
      description: '',
      sku: 'C',
      price: 10000,
      variants: [],
      extras: [],
      image: null,
      active: true,
      available: true,
      version: 0,
    },
    owner.user.id,
  );
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});
it('organiza áreas y mesas, reserva nombres por área y conserva referencias desactivadas', () => {
  configure();
  const second = { ...area, id: randomUUID(), name: 'Barra', position: 1 };
  send(second);
  expect(api.floor.plan(owner).areas.map((a) => a.name)).toEqual(['Barra', 'Terraza']);
  expect(() => send({ ...table, id: randomUUID(), name: '  MESA 1 ' })).toThrow('nombre');
  send({ ...table, id: randomUUID(), areaId: second.id });
  send({ ...area, name: 'Patio', description: 'Jardín', position: 0, version: 1 });
  expect(api.floor.plan(waiter).areas[0]).toMatchObject({
    name: 'Patio',
    position: 0,
    description: 'Jardín',
  });
  send({ ...table, version: 1, outOfService: true });
  expect(api.floor.plan(waiter).tables.find((t) => t.id === tableId)?.state).toBe('out');
  expect(() => send({ ...seat(), version: 2 })).toThrow();
  send({ ...table, active: false, version: 2 });
  send({ ...area, active: false, version: 2 });
  expect(api.floor.plan(waiter).areas.map((a) => a.id)).toEqual([second.id]);
  expect(api.floor.plan(waiter).tables).toHaveLength(1);
  expect(db.prepare('SELECT active FROM dining_table WHERE id=?').get(tableId)?.active).toBe(0);
});
it('protege la mesa asignada incluso por el IPC de pedidos y conserva historial tras reasignar', () => {
  configure();
  const cmd = { requestId: randomUUID(), action: seat() };
  expect(() => send({ ...seat(), guests: 5 }, waiter)).toThrow('capacidad');
  expect(() => send(seat(), other)).toThrow('nombre');
  expect(() => send(seat(), cashier)).toThrow('permiso');
  expect(() => api.floor.plan(identity('cook'))).toThrow('permiso');
  api.floor.write(cmd, waiter);
  api.floor.write(cmd, waiter);
  const id = current().orderId!;
  expect(db.prepare('SELECT count(*) n FROM local_order').get()?.n).toBe(1);
  expect(() => send({ ...seat(), version: 2 })).toThrow('ocupada');
  expect(() => send({ ...area, version: 1, active: false })).toThrow('ocupadas');
  expect(() => send({ ...table, version: 2, active: false })).toThrow('ocupación');
  expect(api.floor.plan(other).tables[0]).toMatchObject({
    state: 'occupied',
    total: null,
    orderId: null,
    waiter: null,
  });
  expect(() => api.orders.read(id, other)).toThrow('otra persona');
  expect(() => api.orders.execute({ id, version: 0, requestId: randomUUID(), action: add }, cashier)).toThrow(
    'mesero',
  );
  const order = api.orders.execute({ id, version: 0, requestId: randomUUID(), action: add }, waiter);
  expect(order.total).toBe(11600);
  send({ id: tableId, type: 'bill', version: 2 }, waiter);
  expect(current()).toMatchObject({ state: 'bill', total: 11600 });
  expect(api.orders.read(id, waiter).state).toBe('open');
  expect(() => send({ id: tableId, type: 'assign', version: 3, waiterId: other.user.id }, waiter)).toThrow(
    'permiso',
  );
  send({ id: tableId, type: 'assign', version: 3, waiterId: other.user.id }, identity('manager'));
  expect(api.orders.history({ page: 0 }, waiter)).toEqual([]);
  expect(api.orders.history({ page: 0 }, other)[0]!.id).toBe(id);
  expect(() => api.orders.execute({ id, version: 1, requestId: randomUUID(), action: add }, waiter)).toThrow(
    'otra persona',
  );
  expect(api.orders.read(id, other).employeeId).toBe(waiter.user.id);
  db.close();
  db = openDatabase(path, migrations);
  api = new FoundationService(db, path, 'test');
  expect(current()).toMatchObject({
    state: 'bill',
    waiterId: other.user.id,
    orderId: id,
    guests: 3,
    total: 11600,
  });
  expect(api.floor.maintenanceBlocker()).toBeTruthy();
  api.orders.execute(
    {
      id,
      version: api.orders.read(id, owner).version,
      requestId: randomUUID(),
      action: { type: 'state', state: 'cancelled' },
    },
    owner,
  );
  expect(current().state).toBe('free');
  expect(api.floor.maintenanceBlocker()).toBeNull();
  send({ ...table, version: current().version, name: 'Mesa histórica', active: false });
  expect(db.prepare('SELECT table_name,outcome,waiter_id FROM table_visit').get()).toMatchObject({
    table_name: 'Mesa 1',
    outcome: 'cancelled',
    waiter_id: other.user.id,
  });
  expect(
    db
      .prepare("SELECT action FROM audit_log WHERE entity_id=? AND action LIKE 'floor.%' ORDER BY rowid")
      .all(tableId)
      .map((r) => r.action),
  ).toEqual(['floor.table', 'floor.open', 'floor.bill', 'floor.assign', 'floor.close', 'floor.table']);
});
it('vincula un pedido de mostrador, mantiene precios y libera solo al liquidar o cancelar', () => {
  configure();
  const order = api.orders.execute(
    { id: randomUUID(), version: 0, requestId: randomUUID(), action: add },
    waiter,
  );
  expect(order.serviceTable).toBeNull();
  expect(() => send({ ...seat(), waiterId: other.user.id, folio: order.folio }, other)).toThrow('folio');
  send({ ...seat(), folio: order.folio }, waiter);
  expect(api.orders.read(order.id, owner)).toMatchObject({
    lines: order.lines,
    total: 11600,
    folio: order.folio,
    serviceTable: { area: 'Terraza', name: 'Mesa 1' },
  });
  const second = randomUUID();
  send({ ...table, id: second, name: 'Mesa 2' });
  expect(() => send({ ...seat(), id: second, folio: order.folio })).toThrow('folio');
  const pending = api.orders.execute(
    {
      id: order.id,
      version: order.version + 1,
      requestId: randomUUID(),
      action: { type: 'state', state: 'pending' },
    },
    cashier,
  );
  const terminal = api.cash.desk({}, cashier).terminals[0]!;
  const session = api.cash.execute(
    { requestId: randomUUID(), action: { type: 'open', terminalId: terminal.id, opening: 10000 } },
    cashier,
  ).sessionId;
  const pay = (version: number, amount: number) =>
    api.cash.execute(
      {
        requestId: randomUUID(),
        action: { type: 'cash', orderId: order.id, sessionId: session, version, amount, received: amount },
      },
      cashier,
    );
  pay(pending.version, 600);
  expect(current().state).toBe('occupied');
  const final = pay(pending.version + 1, 11000);
  expect(current().state).toBe('free');
  expect(api.sales.history({}, owner)).toHaveLength(1);
  send({ ...seat(), version: current().version });
  api.cash.execute(
    {
      requestId: randomUUID(),
      action: {
        type: 'refund',
        sessionId: session,
        version: 3,
        original: final.requestId,
        reason: 'Corrección posterior',
        confirmed: true,
      },
    },
    owner,
  );
  expect(current().orderId).not.toBe(order.id);
  expect(db.prepare('SELECT outcome FROM table_visit WHERE order_id=?').get(order.id)?.outcome).toBe('paid');
});
it('traslada la misma ocupación con autorización y conserva la ruta y las dos versiones', () => {
  configure();
  const to = randomUUID(),
    little = randomUUID(),
    blocked = randomUUID(),
    occupied = randomUUID();
  send({ ...table, id: to, name: 'B' });
  send({ ...table, id: little, name: 'C', capacity: 2 });
  send({ ...table, id: blocked, name: 'D', outOfService: true });
  send({ ...table, id: occupied, name: 'E' });
  send(seat());
  send({ ...seat(), id: occupied });
  const original = api.floor.plan(owner).tables.find((t) => t.id === tableId)!;
  const order = api.orders.execute(
    { id: original.orderId, requestId: randomUUID(), version: 0, action: add },
    waiter,
  );
  const move = {
    type: 'move',
    id: tableId,
    version: original.version,
    destination: to,
    destinationVersion: 1,
  } as const;
  expect(() => send(move, waiter)).toThrow('permiso');
  for (const destination of [tableId, little, blocked, occupied])
    expect(() => send({ ...move, destination })).toThrow();
  expect(() => send({ ...move, destinationVersion: 2 })).toThrow();
  const manager = identity('manager');
  const cmd = { requestId: randomUUID(), action: move };
  api.floor.write(cmd, manager);
  api.floor.write(cmd, manager);
  const plan = api.floor.plan(manager);
  expect(plan.tables.find((t) => t.id === to)).toMatchObject({
    state: 'occupied',
    opened: original.opened,
    waiterId: waiter.user.id,
    guests: 3,
    orderId: order.id,
    total: 11600,
  });
  expect(plan.tables.find((t) => t.id === tableId)).toMatchObject({ state: 'free', version: 3 });
  expect(api.orders.read(order.id, waiter)).toMatchObject({
    version: order.version + 1,
    folio: order.folio,
    lines: order.lines,
    serviceTable: { name: 'B' },
  });
  expect(db.prepare('SELECT from_table,to_table,actor FROM table_transfer').all()).toEqual([
    { from_table: tableId, to_table: to, actor: manager.user.id },
  ]);
  expect(db.prepare('SELECT count(*) n FROM cash_entry').get()?.n).toBe(0);
  send({ type: 'bill', id: to, version: 2 }, waiter);
  expect(() => send({ ...move, id: to, version: 3, destination: tableId, destinationVersion: 3 })).toThrow(
    'cobro',
  );
  expect(db.prepare("SELECT count(*) n FROM audit_log WHERE action='floor.move'").get()?.n).toBe(1);
});
it.each(['floor', 'preparation'] as const)(
  'serializa dos procesos y revierte un fallo de auditoría en %s',
  async (module) => {
    configure();
    const order =
      module === 'preparation'
        ? api.orders.execute({ requestId: randomUUID(), id: randomUUID(), version: 0, action: add }, owner)
        : null;
    const action = order ? { type: 'send' as const, orderId: order.id, version: order.version } : seat();
    const collection = order ? 'prep_batch' : 'table_visit';
    db.exec(
      `CREATE TRIGGER fail_floor BEFORE INSERT ON audit_log WHEN NEW.action='${order ? 'prep.send' : 'floor.open'}' BEGIN SELECT RAISE(ABORT,'rollback floor'); END`,
    );
    expect(() => api[module].write({ requestId: randomUUID(), action }, owner)).toThrow('rollback floor');
    expect(db.prepare('SELECT count(*) n FROM ' + collection).get()?.n).toBe(0);
    db.exec('DROP TRIGGER fail_floor');
    const worker = join(dir, 'floor-worker.cjs');
    buildSync({
      platform: 'node',
      format: 'cjs',
      bundle: true,
      outfile: worker,
      stdin: {
        resolveDir: resolve('.'),
        contents: `
 import {Connection} from './src/infrastructure/database/connection';import {FoundationService} from './src/application/foundation-service';
 const db=new Connection(process.argv[2]), api=new FoundationService(db,'test','test');process.once('message',({cmd,user})=>{let result;try{api.${module}.write(cmd,user);result='ok'}catch(e){result=e.code}finally{db.close()}process.send(result,()=>process.disconnect());});process.send('ready');`,
      },
    });
    const children = [0, 1].map(() =>
      fork(worker, [path], {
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
      for (const c of children) c.send({ cmd: { requestId: randomUUID(), action }, user: owner });
      expect((await Promise.all(results)).map((r) => r[0]).sort()).toEqual(['CONFLICT', 'ok']);
      await Promise.all(exits);
      expect(db.prepare('SELECT count(*) n FROM ' + collection).get()?.n).toBe(1);
      expect(db.prepare('SELECT count(*) n FROM local_order').get()?.n).toBe(1);
    } finally {
      for (const child of children) if (child.exitCode === null) child.kill();
    }
  },
  20000,
);
it('respalda y migra un pedido de mostrador de 0.3.0 sin crear ocupaciones', async () => {
  const legacy = join(dir, 'legacy.sqlite'),
    old = openDatabase(legacy, migrations.slice(0, 8)),
    id = randomUUID();
  try {
    old
      .prepare(
        "INSERT INTO app_user(id,username,display_name,password_hash,role_id,created_at,updated_at) VALUES(?,'antiguo','Usuario','fixture','owner','antes','antes')",
      )
      .run(owner.user.id);
    old
      .prepare(
        "INSERT INTO local_order(folio,id,employee_id,employee,created,updated,version,state,note,lines,rate,included,discount_bps,subtotal,discount,tax,total) VALUES(91,?,?,'Usuario','antes','antes',3,'suspended','Histórico','[]',0,1,0,0,0,0,0)",
      )
      .run(id, owner.user.id);
  } finally {
    old.close();
  }
  const migrated = await openAppDatabase(legacy, migrations, dir, '0.4.0-alpha.1');
  try {
    const s = new FoundationService(migrated, legacy, 'test');
    expect(s.orders.read(id, owner)).toMatchObject({
      folio: 91,
      version: 3,
      note: 'Histórico',
      serviceTable: null,
      state: 'suspended',
    });
    expect(s.floor.plan(owner).tables).toEqual([]);
    expect(migrated.pragma('foreign_key_check')).toEqual([]);
  } finally {
    migrated.close();
  }
  const folder = join(dir, 'backups', 'updates');
  const backup = openDatabase(
    join(folder, readdirSync(folder).find((f) => f.endsWith('.sqlite'))!),
    migrations.slice(0, 8),
  );
  try {
    expect(backup.prepare('SELECT id,folio FROM local_order').get()).toMatchObject({ id, folio: 91 });
    expect(backup.pragma('integrity_check', { simple: true })).toBe('ok');
  } finally {
    backup.close();
  }
});
const prep = (action: PrepAction, user = owner, key = randomUUID()) =>
  api.preparation.write({ requestId: key, action }, user);
const pageOf = (id: string, user = owner) =>
  api.preparation.page({ orderId: id, page: 0, active: false }, user);
const editOrder = (id: string, version: number, action: Action, user = owner) =>
  api.orders.execute({ id, version, requestId: randomUUID(), action }, user);
it('envía solo nuevas unidades y conserva originales, autorizaciones y correcciones de mostrador', () => {
  const id = randomUUID(),
    cook = identity('cook'),
    manager = identity('manager');
  let o = api.orders.execute({ id, version: 0, requestId: randomUUID(), action: add }, waiter);
  const source = o.lines[0]!.id;
  const change = (quantity: number, note: string) =>
    editOrder(id, o.version, { type: 'line', lineId: source, quantity, note }, waiter);
  o = change(2, 'Sin sal');
  const sendFirst = { type: 'send', orderId: id, version: o.version } as const,
    key = randomUUID();
  prep(sendFirst, waiter, key);
  prep(sendFirst, waiter, key);
  expect(() => prep(sendFirst, waiter)).toThrow('nuevos');
  expect(() => prep(sendFirst, other)).toThrow();
  expect(() => prep({ ...sendFirst, orderId: randomUUID() }, owner)).toThrow();
  expect(() => prep(sendFirst, cook)).toThrow('permiso');
  expect(() => pageOf(id, cashier)).toThrow('permiso');
  expect(() => pageOf(id, other)).toThrow();
  expect(() => change(1, 'Sin sal')).toThrow('comanda');
  expect(() => change(2, 'Extra sal')).toThrow('comanda');
  expect(() => editOrder(id, o.version, { type: 'remove', lineId: source })).toThrow('comanda');
  expect(() => editOrder(id, o.version, { type: 'state', state: 'cancelled' })).toThrow('comandas');
  expect(() => change(-1, 'Sin sal')).toThrow();
  o = change(3, 'Sin sal');
  prep({ ...sendFirst, version: o.version }, waiter);
  const data = pageOf(id, cook);
  expect(data.batches.map((b) => b.lines[0]!.quantity)).toEqual([1, 2]);
  expect(data.sent[source]).toBe(3);
  expect(data.batches[1]).toMatchObject({ seq: 1, tableName: null, actor: waiter.user.displayName });
  const l = data.batches[1]!.lines[0]!;
  expect(l.snapshot).toEqual({
    name: 'Comida',
    sku: 'C',
    productId,
    variant: null,
    extras: [],
    note: 'Sin sal',
  });
  const cmd = { lineId: l.id, version: 1 };
  expect(() => prep({ ...cmd, type: 'advance', target: 'ready' }, cook)).toThrow('Transición');
  expect(() => prep({ ...cmd, type: 'advance', target: 'cooking' }, waiter)).toThrow('permiso');
  prep({ ...cmd, type: 'advance', target: 'cooking' }, cook);
  expect(() => prep({ ...cmd, type: 'advance', target: 'cooking' }, cook)).toThrow('cambió');
  prep({ ...cmd, version: 2, type: 'request', reason: 'Cambiar guarnición' }, waiter);
  expect(() => prep({ ...cmd, version: 3, type: 'advance', target: 'ready' }, cook)).toThrow('solicitud');
  expect(() =>
    prep({ ...cmd, version: 3, type: 'amend', note: 'Con arroz', reason: 'Autorizada' }, waiter),
  ).toThrow('permiso');
  prep({ ...cmd, version: 3, type: 'amend', note: 'Con arroz', reason: 'Autorizada' }, manager);
  expect(pageOf(id).batches[1]!.lines[0]).toMatchObject({
    note: 'Con arroz',
    snapshot: { note: 'Sin sal' },
    request: '',
  });
  prep({ ...cmd, version: 4, type: 'advance', target: 'ready' }, cook);
  expect(() => prep({ ...cmd, version: 5, type: 'amend', note: 'Otra', reason: 'Tarde' })).toThrow();
  prep({ ...cmd, version: 5, type: 'advance', target: 'delivered' }, waiter);
  expect(() => prep({ ...cmd, version: 6, type: 'cancel', reason: 'Tarde', deduct: false })).toThrow();
  const events = api.preparation.events({ lineId: l.id, page: 0 }, owner);
  expect(events.map((e) => e.kind)).toEqual(['advance', 'advance', 'amend', 'request', 'advance', 'send']);
  expect(events[2]).toMatchObject({
    actor: manager.user.displayName,
    detail: { oldNote: 'Sin sal', note: 'Con arroz' },
  });
  expect(() => api.preparation.events({ lineId: l.id, page: 0 }, other)).toThrow();
  const extra = data.batches[0]!.lines[0]!,
    cancel = {
      type: 'cancel',
      lineId: extra.id,
      version: 1,
      reason: 'No se preparó',
      deduct: true,
    } as const;
  expect(() => prep(cancel, waiter)).toThrow('permiso');
  const once = randomUUID();
  prep(cancel, manager, once);
  prep(cancel, manager, once);
  expect(api.orders.read(id, owner)).toMatchObject({
    version: o.version + 1,
    total: 23200,
    lines: [{ quantity: 2 }],
  });
  expect(pageOf(id).sent[source]).toBe(2);
  expect(pageOf(id).batches[0]!.lines[0]!.state).toBe('cancelled');
  expect(api.preparation.maintenanceBlocker()).toBeNull();
});
it('guarda varias líneas juntas y resuelve una solicitud sin duplicar envíos ni alterar el pedido', () => {
  const id = randomUUID(),
    one = api.orders.execute({ id, version: 0, action: add, requestId: randomUUID() }, waiter);
  const two = api.orders.execute(
    { id, version: one.version, action: add, requestId: randomUUID() },
    waiter,
  );
  const order = editOrder(id, two.version, { type: 'note', note: 'Primera ronda' }, waiter);
  const key = randomUUID(),
    sendAction = { type: 'send' as const, orderId: id, version: order.version };
  prep(sendAction, waiter, key);
  const saved = pageOf(id),
    batch = saved.batches[0]!;
  expect(saved.batches).toHaveLength(1);
  expect(batch.lines).toHaveLength(2);
  expect(batch.orderNote).toBe('Primera ronda');
  expect(api.preparation.maintenanceBlocker()).toBeTruthy();
  expect(() => prep(sendAction, owner, key)).toThrow('Identificador');
  expect(() => prep({ ...sendAction, version: two.version }, waiter, key)).toThrow('Identificador');
  const lineId = batch.lines[0]!.id;
  prep({ type: 'request', lineId, version: 1, reason: '¿Se puede cancelar?' }, waiter);
  prep(
    { type: 'dismiss', lineId, version: 2, reason: 'El cliente confirmó la orden.' },
    identity('manager'),
  );
  expect(api.preparation.events({ lineId, page: 0 }, waiter).map((e) => e.kind)).toEqual([
    'dismiss',
    'request',
    'send',
  ]);
  expect(api.orders.read(id, owner)).toEqual(order);
  expect(db.prepare("SELECT count(*) n FROM audit_log WHERE action LIKE 'prep.%'").get()?.n).toBe(3);
});
it('conserva el origen, sigue traslados y mantiene separados la preparación, los abonos y el ticket liquidado', () => {
  configure();
  const destination = randomUUID();
  send({ ...table, id: destination, name: 'B' });
  send(seat());
  const id = api.floor.plan(owner).tables.find((t) => t.id === tableId)!.orderId!;
  let order = api.orders.execute({ id, version: 0, requestId: randomUUID(), action: add }, waiter);
  const submit = () => prep({ type: 'send', orderId: id, version: order.version }, waiter);
  submit();
  send({ type: 'move', id: tableId, version: 2, destination, destinationVersion: 1 });
  order = api.orders.read(id, waiter);
  expect(submit).toThrow('nuevos');
  expect(pageOf(id).batches[0]).toMatchObject({ area: 'Terraza', tableName: 'Mesa 1', currentTable: 'B' });
  order = editOrder(id, order.version, { type: 'state', state: 'suspended' });
  expect(submit).toThrow();
  order = editOrder(id, order.version, { type: 'state', state: 'open' });
  order = api.orders.execute({ id, version: order.version, action: add, requestId: randomUUID() }, waiter);
  submit();
  send({ type: 'assign', id: destination, version: 2, waiterId: other.user.id });
  expect(() => pageOf(id, waiter)).toThrow();
  expect(pageOf(id, other).batches).toHaveLength(2);
  order = editOrder(id, api.orders.read(id, owner).version, { type: 'state', state: 'pending' }, cashier);
  const terminalId = api.cash.desk({}, cashier).terminals[0]!.id;
  const sessionId = api.cash.execute(
    { requestId: randomUUID(), action: { type: 'open', opening: 0, terminalId } },
    cashier,
  ).sessionId;
  function pay(amount: number) {
    api.cash.execute(
      {
        requestId: randomUUID(),
        action: {
          type: 'cash',
          orderId: id,
          version: api.orders.read(id, owner).version,
          sessionId,
          amount,
          received: amount,
        },
      },
      cashier,
    );
  }
  pay(500);
  const cancel = {
    type: 'cancel',
    lineId: pageOf(id).batches[0]!.lines[0]!.id,
    version: 1,
    reason: 'Falta producto',
    deduct: true,
  } as const;
  expect(() => prep(cancel)).toThrow('sin movimientos');
  expect(() =>
    editOrder(id, api.orders.read(id, owner).version, { type: 'state', state: 'cancelled' }),
  ).toThrow('cobros');
  prep({ ...cancel, deduct: false });
  pay(22700);
  const receipts = db.prepare('SELECT * FROM receipt WHERE order_id=?').all(id),
    movements = db.prepare('SELECT * FROM cash_entry WHERE order_id=?').all(id);
  const older = { ...cancel, lineId: pageOf(id).batches[1]!.lines[0]!.id };
  expect(() => prep(older)).toThrow();
  prep({ ...older, deduct: false });
  expect(api.orders.read(id, owner)).toMatchObject({ state: 'paid', total: 23200 });
  expect(() => prep({ type: 'send', orderId: id, version: api.orders.read(id, owner).version })).toThrow();
  expect(pageOf(id).batches.every((b) => b.closed && b.currentTable === 'B')).toBe(true);
  expect(receipts.length).toBeGreaterThan(0);
  expect(db.prepare('SELECT * FROM receipt WHERE order_id=?').all(id)).toEqual(receipts);
  expect(db.prepare('SELECT * FROM cash_entry WHERE order_id=?').all(id)).toEqual(movements);
});
it('migra un servicio abierto del esquema 9 con respaldo y reabre los envíos confirmados', async () => {
  const legacy = join(dir, '4.1.sqlite'),
    old = openDatabase(legacy, migrations.slice(0, 9));
  const previous = new FoundationService(old, legacy, '0.4.0-alpha.1');
  for (const u of [owner, waiter])
    old
      .prepare(
        "INSERT INTO app_user(id,username,display_name,password_hash,role_id,created_at,updated_at) VALUES(?,?,?,'fixture',?,'now','now')",
      )
      .run(u.user.id, u.user.username, u.user.displayName, u.user.role);
  previous.saveRestaurant(
    { name: 'Anterior', address: '', phone: '', timezone: 'America/Mexico_City', expectedVersion: 0 },
    owner.user.id,
  );
  for (const action of [area, table, seat()])
    previous.floor.write({ action, requestId: randomUUID() }, owner);
  const prior = previous.floor.plan(owner),
    id = prior.tables[0]!.orderId!;
  previous.catalog.saveCategory(
    { id: cat, name: 'Cocina', icon: '🌮', position: 0, active: true, version: 0 },
    owner.user.id,
  );
  previous.catalog.saveProduct(
    {
      id: productId,
      categoryId: cat,
      name: 'Taco',
      sku: 'T',
      description: '',
      price: 1000,
      variants: [{ name: 'Grande', cents: 1500 }],
      extras: [{ name: 'Queso', cents: 100 }],
      image: null,
      active: true,
      available: true,
      version: 0,
    },
    owner.user.id,
  );
  const order = previous.orders.execute(
    { id, version: 0, requestId: randomUUID(), action: { ...add, variant: 'Grande', extras: ['Queso'] } },
    waiter,
  );
  old.close();
  let upgraded = await openAppDatabase(legacy, migrations, dir, '0.4.0-alpha.2');
  const key = randomUUID(),
    cmd = { requestId: key, action: { type: 'send', orderId: id, version: order.version } };
  try {
    const service = new FoundationService(upgraded, legacy, 'test');
    expect(service.orders.read(id, owner)).toEqual(order);
    expect(service.floor.plan(owner).tables[0]!.orderId).toBe(id);
    service.preparation.write(cmd, waiter);
  } finally {
    upgraded.close();
  }
  upgraded = await openAppDatabase(legacy, migrations, dir, '0.4.0-alpha.2');
  try {
    const service = new FoundationService(upgraded, legacy, 'test');
    service.preparation.write(cmd, waiter);
    const r = service.preparation.page({ orderId: id, page: 0, active: true }, waiter);
    expect(r.batches).toHaveLength(1);
    expect(r.batches[0]!.lines[0]!.snapshot).toMatchObject({ variant: 'Grande', extras: ['Queso'] });
    expect(upgraded.pragma('foreign_key_check')).toEqual([]);
  } finally {
    upgraded.close();
  }
  const folder = join(dir, 'backups', 'updates'),
    backup = openDatabase(
      join(folder, readdirSync(folder).find((f) => f.endsWith('.sqlite'))!),
      migrations.slice(0, 9),
    );
  try {
    expect(backup.prepare('SELECT lines,total FROM local_order WHERE id=?').get(id)).toMatchObject({
      lines: JSON.stringify(order.lines),
      total: order.total,
    });
  } finally {
    backup.close();
  }
});
