import { beforeEach, afterEach, it, expect } from 'vitest';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { buildSync } from 'esbuild';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, readdirSync, copyFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { FoundationService } from '../../src/application/foundation-service';
import { OperationGate } from '../../src/application/operation-gate';
import { loadMigrations, openDatabase } from '../../src/infrastructure/database/database';
import { openAppDatabase } from '../../src/infrastructure/database/open-app-database';
import type { Connection } from '../../src/infrastructure/database/connection';
import type { Identity } from '../../src/shared/auth';
import type { CashAction } from '../../src/shared/cash';
import type { Order } from '../../src/shared/orders';

const migrations = loadMigrations(resolve('src/infrastructure/database/migrations'));
let directory: string,
  path: string,
  db: Connection,
  service: FoundationService,
  owner: Identity,
  cashier: Identity;
let order: Order, terminal: string;
function login(role: 'cashier' | 'owner'): Identity {
  const id = randomUUID();
  db.prepare(
    "INSERT INTO app_user(id,username,display_name,password_hash,role_id,created_at,updated_at) VALUES(?,?,?,'fixture',?,'now','now')",
  ).run(id, role, role, role);
  return {
    user: {
      id,
      role,
      username: role,
      displayName: role,
      active: true,
      mustChangePassword: false,
      version: 1,
    },
    permissions:
      role === 'owner'
        ? ['orders.work', 'cash.work', 'cash.supervise', 'orders.supervise']
        : ['orders.work', 'cash.work'],
    expiresAt: '',
  };
}
const send = (action: CashAction, actor = owner) =>
  service.cash.execute({ requestId: randomUUID(), action }, actor);
const desk = (sessionId: string) => service.cash.desk({ sessionId }, owner);
function open(opening = 10000, actor = owner) {
  return send({ type: 'open', terminalId: terminal, opening }, actor).sessionId;
}
function payment(sessionId: string, amount: number, received = amount): CashAction {
  return {
    type: 'cash',
    sessionId,
    orderId: order.id,
    version: service.orders.read(order.id, owner).version,
    amount,
    received,
  };
}
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'mesa-finance-'));
  path = join(directory, 'data.sqlite');
  db = openDatabase(path, migrations);
  service = new FoundationService(db, path, 'test');
  owner = login('owner');
  cashier = login('cashier');
  terminal = service.cash.desk({}, owner).terminals[0]!.id;
  service.saveRestaurant(
    {
      name: 'Restaurante',
      address: '',
      phone: '',
      timezone: 'America/Mexico_City',
      expectedVersion: 0,
      taxIncluded: false,
      taxBps: 1600,
    },
    owner.user.id,
  );
  const categoryId = randomUUID(),
    productId = randomUUID();
  service.catalog.saveCategory(
    { id: categoryId, name: 'Comida', position: 0, active: true, icon: '🌮', version: 0 },
    owner.user.id,
  );
  service.catalog.saveProduct(
    {
      id: productId,
      categoryId,
      name: 'Plato',
      sku: 'P',
      price: 10001,
      active: true,
      available: true,
      image: null,
      variants: [],
      extras: [],
      version: 0,
      description: '',
    },
    owner.user.id,
  );
  order = service.orders.execute(
    {
      id: randomUUID(),
      requestId: randomUUID(),
      version: 0,
      action: { type: 'add', productId, productVersion: 1, variant: null, extras: [] },
    },
    owner,
  );
  order = service.orders.execute(
    {
      id: order.id,
      requestId: randomUUID(),
      version: order.version,
      action: { type: 'state', state: 'pending' },
    },
    owner,
  );
});
afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

it('abre y cierra una sola vez, supervisa permisos y conserva el arqueo', () => {
  const id = open(10000, cashier);
  expect(() => open()).toThrow('abierta');
  expect(desk(id).summary?.expected).toBe(10000);
  expect(() =>
    send({ type: 'withdrawal', sessionId: id, amount: 1, reason: 'Cambio', version: 1 }, cashier),
  ).toThrow('permiso');
  send({ type: 'income', sessionId: id, amount: 99, reason: 'Fondo adicional', version: 1 });
  send({ type: 'withdrawal', sessionId: id, amount: 150, reason: 'Compra', version: 2 });
  expect(() => send({ type: 'close', sessionId: id, counted: 9900, version: 2 }, cashier)).toThrow('cambió');
  send({ type: 'close', sessionId: id, counted: 9900, version: 3 }, cashier);
  expect(desk(id).closure).toMatchObject({
    actor: 'cashier',
    counted: 9900,
    difference: -49,
    summary: { expected: 9949, income: 99, withdrawal: -150, operations: 2 },
  });
  expect(() => send({ type: 'close', sessionId: id, counted: 9900, version: 4 })).toThrow('cerrada');
  expect(() => db.exec('DELETE FROM cash_close')).toThrow('immutable');
  expect(() => db.exec('UPDATE cash_entry SET amount=0')).toThrow('immutable');
  const other = open();
  expect(() => service.cash.desk({ sessionId: other }, cashier)).toThrow('permiso');
  expect(() => send(payment(other, 10), cashier)).toThrow('permiso');
});
it('persiste cobro mixto y cambio exacto, serializa dos conexiones y bloquea editar precios', () => {
  const id = open();
  expect(order.total).toBe(11601);
  const first = { requestId: randomUUID(), action: payment(id, 5000, 10000) };
  service.cash.execute(first, owner);
  const second = openDatabase(path, migrations);
  try {
    const other = new FoundationService(second, path, 'test');
    expect(other.cash.execute(first, owner)).toMatchObject({ requestId: first.requestId });
    expect(() => other.cash.execute({ ...first, requestId: randomUUID() }, owner)).toThrow('cambió');
    expect(() => other.cash.execute({ ...first, action: { ...first.action, amount: 1 } }, owner)).toThrow(
      'clave',
    );
    const recovered = other.cash.checkout(order.id, owner);
    expect(recovered).toMatchObject({
      balance: 6601,
      paid: 5000,
      entries: [{ amount: 5000, received: 10000, changeDue: 5000 }],
    });
    expect(() => send({ type: 'close', sessionId: id, version: 2, counted: 15000 })).toThrow('parciales');
    expect(() =>
      service.orders.execute(
        {
          id: order.id,
          requestId: randomUUID(),
          version: recovered.order.version,
          action: { type: 'state', state: 'open' },
        },
        owner,
      ),
    ).toThrow('confirmados');
    send({
      type: 'card',
      sessionId: id,
      orderId: order.id,
      version: recovered.order.version,
      amount: 6600,
      reference: 'TEST',
      externalConfirmed: true,
    });
    send({
      type: 'transfer',
      sessionId: id,
      orderId: order.id,
      version: recovered.order.version + 1,
      amount: 1,
      reference: '',
      externalConfirmed: true,
    });
    expect(other.cash.checkout(order.id, owner)).toMatchObject({ balance: 0, order: { state: 'paid' } });
    expect(desk(id).summary).toMatchObject({
      cash: 5000,
      card: 6600,
      transfer: 1,
      expected: 15000,
      pending: 0,
    });
  } finally {
    second.close();
  }
});
it('rechaza importes inválidos, pagos insuficientes, referencias sin confirmar y sobrepagos', () => {
  const id = open();
  for (const amount of [-1, 0, 1.1, 11602, 1000000000000]) expect(() => send(payment(id, amount))).toThrow();
  expect(() => send(payment(id, 200, 199))).toThrow('insuficiente');
  expect(() =>
    service.cash.execute(
      {
        requestId: randomUUID(),
        action: {
          type: 'card',
          amount: 1,
          version: order.version,
          orderId: order.id,
          sessionId: id,
          reference: '',
          externalConfirmed: false,
        },
      },
      owner,
    ),
  ).toThrow();
  expect(() =>
    send({ type: 'withdrawal', sessionId: id, version: 1, amount: 10001, reason: 'Excesivo' }),
  ).toThrow();
  expect(desk(id).entries).toHaveLength(0);
  db.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT,'rollback'); END");
  expect(() => send(payment(id, 100))).toThrow('rollback');
  expect(service.cash.checkout(order.id, owner)).toMatchObject({
    balance: 11601,
    entries: [],
    order: { version: order.version },
  });
});
it('revierte pagos y movimientos sin alterar un cierre histórico', () => {
  const id = open(),
    sale = send(payment(id, 11601, 12000));
  send({ type: 'close', sessionId: id, counted: 21601, version: 2 });
  const next = open(20000);
  send({
    type: 'refund',
    sessionId: next,
    version: 1,
    original: sale.requestId,
    confirmed: true,
    reason: 'Devolución entregada',
  });
  expect(service.cash.checkout(order.id, owner)).toMatchObject({
    balance: 11601,
    order: { state: 'pending' },
  });
  expect(desk(id).closure?.summary.expected).toBe(21601);
  expect(desk(next).summary?.expected).toBe(8399);
  expect(() =>
    send({
      type: 'void',
      sessionId: next,
      version: 2,
      original: sale.requestId,
      confirmed: true,
      reason: 'Otra',
    }),
  ).toThrow('corregido');
  const deposit = send({ type: 'income', sessionId: next, version: 2, amount: 7, reason: 'Ajuste' });
  send({
    type: 'void',
    sessionId: next,
    version: 3,
    original: deposit.requestId,
    reason: 'Captura duplicada',
    confirmed: true,
  });
  expect(desk(next).summary?.income).toBe(0);
  expect(
    db.prepare("SELECT count(*) n FROM audit_log WHERE action IN ('cash.refund','cash.void')").get()?.n,
  ).toBe(2);
});
it('rechaza actualización con caja abierta y escrituras durante mantenimiento', async () => {
  const gate = new OperationGate(() => service.cash.maintenanceBlocker()),
    id = open();
  expect(() => gate.enterMaintenance()).toThrow('Cierra');
  send({ type: 'close', sessionId: id, counted: 10000, version: 1 });
  const release = gate.enterMaintenance();
  await expect(gate.run(async () => open())).rejects.toThrow();
  release();
});
it('dos procesos con el mismo saldo abierto solo contabilizan un cobro', async () => {
  const sessionId = open(),
    action = payment(sessionId, 11601, 12000);
  const worker = join(directory, 'cash-process.cjs');
  buildSync({
    platform: 'node',
    format: 'cjs',
    bundle: true,
    outfile: worker,
    stdin: {
      resolveDir: resolve('.'),
      contents: `
 import {Connection} from './src/infrastructure/database/connection';
 import {FoundationService} from './src/application/foundation-service';
 const db=new Connection(process.argv[2]), api=new FoundationService(db,process.argv[2],'test');
 process.once('message',({cmd,user})=>{
  let result;try{api.cash.execute(cmd,user);result='ok';}catch(e){result=e.code;}finally{db.close();}
  process.send(result,()=>process.disconnect());
 });process.send('ready');`,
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
    const ready = await Promise.all(children.map((child) => once(child, 'message')));
    expect(ready.map((r) => r[0])).toEqual(['ready', 'ready']);
    const result = children.map((child) => once(child, 'message'));
    const exits = children.map((child) => once(child, 'exit'));
    for (const child of children) child.send({ cmd: { requestId: randomUUID(), action }, user: owner });
    expect((await Promise.all(result)).map((r) => r[0]).sort()).toEqual(['CONFLICT', 'ok']);
    await Promise.all(exits);
    expect(desk(sessionId).entries).toHaveLength(1);
    expect(service.cash.checkout(order.id, owner).balance).toBe(0);
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
  }
}, 20000);
it('liquida un pedido con descuento total sin ingreso ni cambio ficticio y comprueba límites', () => {
  const id = open(999999999999);
  expect(() => send({ type: 'income', sessionId: id, version: 1, amount: 1, reason: 'Exceso' })).toThrow();
  function edit(action: unknown) {
    order = service.orders.execute(
      { id: order.id, requestId: randomUUID(), version: order.version, action },
      owner,
    );
  }
  edit({ type: 'state', state: 'open' });
  edit({ type: 'discount', bps: 10000 });
  edit({ type: 'state', state: 'pending' });
  expect(order.total).toBe(0);
  send(payment(id, 0, 0));
  expect(service.cash.checkout(order.id, owner)).toMatchObject({
    paid: 0,
    balance: 0,
    order: { state: 'paid' },
  });
  expect(desk(id).summary).toMatchObject({ expected: 999999999999, cash: 0 });
});
it('restaura el respaldo de esquema 6 tras migrar conservando folio y solicitudes', async () => {
  const oldPath = join(directory, 'previous.sqlite'),
    old = openDatabase(oldPath, migrations.slice(0, 6));
  const user = owner.user.id,
    request = randomUUID();
  try {
    old
      .prepare(
        "INSERT INTO app_user(id,username,display_name,password_hash,role_id,created_at,updated_at) VALUES(?,'ana','Ana','fixture','owner','now','now')",
      )
      .run(user);
    old
      .prepare(
        "INSERT INTO local_order(folio,id,employee_id,employee,created,updated,version,state,note,lines,rate,included,discount_bps,subtotal,discount,tax,total) VALUES(27,?,?,'Ana','now','now',2,'pending','Mesa 3',?,1600,0,0,10001,0,1600,11601)",
      )
      .run(order.id, user, JSON.stringify(order.lines));
    old.prepare('INSERT INTO order_request VALUES(?,?,?,?)').run(request, order.id, user, 'original');
  } finally {
    old.close();
  }
  const migrated = await openAppDatabase(oldPath, migrations, directory, 'alpha.3');
  try {
    expect(new FoundationService(migrated, oldPath, 'test').cash.checkout(order.id, owner)).toMatchObject({
      order: { folio: 27, note: 'Mesa 3' },
      balance: 11601,
    });
    expect(migrated.prepare('SELECT digest FROM order_request WHERE id=?').get(request)?.digest).toBe(
      'original',
    );
  } finally {
    migrated.close();
  }
  const backups = join(directory, 'backups', 'updates'),
    restored = join(directory, 'restored.sqlite');
  copyFileSync(join(backups, readdirSync(backups).find((n) => n.endsWith('.sqlite'))!), restored);
  const recovery = openDatabase(restored, migrations.slice(0, 6));
  try {
    expect(recovery.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(recovery.pragma('foreign_key_check')).toEqual([]);
    expect(recovery.prepare('SELECT folio,state,total FROM local_order').get()).toMatchObject({
      folio: 27,
      state: 'pending',
      total: 11601,
    });
    expect(recovery.prepare('SELECT digest FROM order_request').get()?.digest).toBe('original');
  } finally {
    recovery.close();
  }
});
