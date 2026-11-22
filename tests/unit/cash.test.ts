import {printHtml} from '../../src/shared/thermal';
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
        ? ['restaurant.write','orders.work', 'cash.work', 'cash.supervise', 'orders.supervise']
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
  const zero=service.sales.detail(service.sales.history({},owner)[0]!.id,owner);
  expect(zero.body).toMatchObject({subtotal:10001,discount:10001,tax:0,total:0});
  expect(service.cash.checkout(order.id, owner)).toMatchObject({
    paid: 0,
    balance: 0,
    order: { state: 'paid' },
  });
  expect(desk(id).summary).toMatchObject({ expected: 999999999999, cash: 0 });
});
it('congela artículos, impuestos, datos del negocio y pagos mixtos al liquidar una sola vez', () => {
  const id = open(),
    partial = send(payment(id, 5000, 10000));
  expect(service.cash.checkout(order.id, owner).receiptId).toBeNull();
  expect(service.sales.dashboard(owner)).toMatchObject({ count: 0, net: 0, methods: { cash: 5000 } });
  const cmd = {
    requestId: randomUUID(),
    action: {
      type: 'card',
      orderId: order.id,
      sessionId: id,
      version: order.version + 1,
      amount: 6601,
      reference: 'terminal',
      externalConfirmed: true,
    },
  };
  service.cash.execute(cmd, owner);
  service.cash.execute(cmd, owner);
  const rows = service.sales.history(
    { kind: 'sale', folio: order.folio, employee: 'ow', method: 'card' },
    owner,
  );
  expect(rows).toHaveLength(1);
  const receiptId = rows[0]!.id;
  const receipt = service.sales.detail(receiptId, owner);
  expect(receipt.body).toMatchObject({
    store: 'Restaurante',
    subtotal: 10001,
    tax: 1600,
    total: 11601,
    taxes: [{ rate: 1600, tax: 1600 }],
    payments: [
      { id: partial.requestId, received: 10000, amount: 5000, changeDue: 5000 },
      { amount: 6601, method: 'card' },
    ],
  });
  expect(printHtml(receipt, true, 58)).toContain('COPIA');
  expect(printHtml(receipt, false, 80)).toContain('Tarjeta · registro manual');
  db.exec("UPDATE restaurant SET name='Nuevo',tax_bps=0;UPDATE product SET price=0,name='Nuevo'");
  expect(service.sales.detail(receiptId, owner).body).toEqual(receipt.body);
  expect(service.sales.dashboard(owner)).toMatchObject({
    gross: 11601,
    net: 11601,
    count: 1,
    average: 11601,
    methods: { cash: 5000, card: 6601 },
  });
  expect(service.sales.history({ page: 1 }, owner)).toEqual([]);
  expect(service.sales.history({ method: 'transfer' }, owner)).toEqual([]);
  expect(service.sales.history({}, cashier)).toEqual([]);
  expect(() => service.sales.detail(receiptId, cashier)).toThrow();
  const print = { id: randomUUID(), receiptId, copies: 1, copy: true, previous: null, last: null };
  expect(() => service.printing.enqueue(print, cashier)).toThrow();
  const manager: Identity = { ...cashier, user: { ...cashier.user, role: 'manager' }, permissions: ['cash.work', 'cash.supervise'] };
  expect(service.sales.detail(receiptId, manager).id).toBe(receiptId);
  expect(service.printing.enqueue(print, manager)).toBe(print.id);
  expect(() => service.printing.config(manager)).toThrow();
  for (const role of ['waiter', 'cook'] as const)
    expect(() =>
      service.sales.history(
        {},
        { ...cashier, user: { ...cashier.user, role }, permissions: ['workspace.read'] },
      ),
    ).toThrow();
  expect(() => db.exec('DELETE FROM receipt')).toThrow('immutable');
});
it('revierte el cobro si falla el guardado del ticket', () => {
  const session = open();
  db.exec(
    "CREATE TRIGGER fail_receipt BEFORE INSERT ON receipt BEGIN SELECT RAISE(ABORT,'receipt failure'); END",
  );
  expect(() => send(payment(session, order.total))).toThrow('receipt failure');
  expect(service.cash.checkout(order.id, owner)).toMatchObject({
    balance: order.total,
    entries: [],
    receiptId: null,
  });
});
it('vincula correctivos y nuevas liquidaciones sin duplicar venta ni cambiar el corte', () => {
  const first = open(),
    pay = send(payment(first, order.total)),
    original = service.sales.history({}, owner)[0]!;
  send({ type: 'close', sessionId: first, counted: 21601, version: 2 });
  const next = open(20000);
  send({
    type: 'refund',
    sessionId: next,
    original: pay.requestId,
    reason: 'Devuelto en efectivo',
    confirmed: true,
    version: 1,
  });
  expect(service.sales.history({ kind: 'affected' }, owner)).toMatchObject([{ id: original.id }]);
  expect(service.sales.history({ kind: 'refund' }, owner)).toMatchObject([
    { original: original.id, amount: -order.total },
  ]);
  expect(service.sales.dashboard(owner)).toMatchObject({ gross: 11601, refund: 11601, net: 0, count: 1 });
  expect(() =>
    service.orders.execute(
      {
        requestId: randomUUID(),
        id: order.id,
        version: service.orders.read(order.id, owner).version,
        action: { type: 'state', state: 'open' },
      },
      owner,
    ),
  ).toThrow('artículos originales');
  send(payment(next, order.total));
  expect(service.sales.history({}, owner).map((s) => s.kind)).toEqual(['settlement', 'refund', 'sale']);
  expect(service.sales.dashboard(owner)).toMatchObject({
    gross: 11601,
    restored: 11601,
    net: 11601,
    count: 1,
  });
  expect(desk(first).closure?.summary.expected).toBe(21601);
});
it('cola durable con recuperación de envío incierto, reintento explícito y auditoría', () => {
  const config = service.printing.config(owner).settings;
  expect(() => service.printing.config(cashier)).toThrow();
  expect(() =>
    service.printing.save({ ...config, logo: 'data:text/html;base64,WA==' }, owner, [], (b) => b),
  ).toThrow();
  service.printing.save({ ...config, automatic: true, paper: 58 }, owner, [], (b) => b);
  const session = open(10000, cashier);
  send(payment(session, order.total), cashier);
  const receiptId = service.sales.history({}, cashier)[0]!.id,
    first = service.printing.claim()!;
  expect(first).toMatchObject({ receiptId, paper: 58, attempt: 1, copy: 0 });
  expect(service.printing.pending()).toBe(false);
  db.close();
  db = openDatabase(path, migrations);
  service = new FoundationService(db, path, 'test');
  service.printing.recover();
  expect(service.sales.detail(receiptId, cashier).jobs[0]?.status).toBe('unknown');
  const cmd = { id: randomUUID(), receiptId, last: first.id, previous: null, copies: 1, copy: true };
  expect(() => service.printing.enqueue(cmd, cashier)).toThrow('Confirma');
  const retry = { ...cmd, previous: first.id };
  expect(service.printing.enqueue(retry, cashier)).toBe(retry.id);
  expect(service.printing.enqueue(retry, cashier)).toBe(retry.id);
  expect(() => service.printing.enqueue({ ...retry, id: randomUUID() }, cashier)).toThrow();
  const second = service.printing.claim()!;
  expect(second).toMatchObject({ attempt: 2, copy: 1 });
  service.printing.finish(second.id, { status: 'error', error: 'Sin impresora' });
  expect(service.sales.detail(receiptId, cashier).jobs[0]?.error).toBe('Sin impresora');
  expect(
    db
      .prepare("SELECT count(*) n FROM audit_log WHERE action='receipt.reprint' AND actor_id=?")
      .get(cashier.user.id)?.n,
  ).toBe(1);
  expect(desk(session).entries).toHaveLength(1);
  expect(service.sales.dashboard(cashier).net).toBe(order.total);
});
it('migra un cobro real de esquema 7, conserva la copia recuperable y reconoce el día local', async () => {
  const oldPath = join(directory, 'alpha3.sqlite');
  const old = openDatabase(oldPath, migrations.slice(0, 7)),
    entry = randomUUID(),
    session = randomUUID(),
    issued = '2026-11-21T03:00:00.000Z';
  try {
    old
      .prepare(
        "INSERT INTO app_user(id,username,display_name,password_hash,role_id,created_at,updated_at) VALUES(?,'owner','owner','fixture','owner',?,?)",
      )
      .run(owner.user.id, issued, issued);
    const previous = new FoundationService(old, oldPath, '0.3.0-alpha.3');
    previous.saveRestaurant(
      { name: 'Restaurante', address: '', phone: '', timezone: 'America/Mexico_City', expectedVersion: 0 },
      owner.user.id,
    );
    old.prepare("UPDATE sync_outbox SET created_at='2026-11-19T11:00:00.000Z'").run();
    old
      .prepare(
        "INSERT INTO local_order(id,employee_id,employee,created,updated,version,state,note,lines,rate,included,discount_bps,subtotal,discount,tax,total) VALUES(?,?,'owner',?,?,2,'pending','',?,1600,0,0,10001,0,1600,11601)",
      )
      .run(order.id, owner.user.id, issued, issued, JSON.stringify(order.lines));
    old
      .prepare(
        'INSERT INTO cash_session(id,terminal_id,employee_id,employee_name,opened,opening) VALUES(?,?,?,?,?,?)',
      )
      .run(session, terminal, owner.user.id, 'owner', issued, 50000);
    old.prepare('INSERT INTO cash_request VALUES(?,?,?,?)').run(entry, owner.user.id, 'v7', session);
    old
      .prepare(
        "INSERT INTO cash_entry(id,session_id,order_id,kind,bucket,amount,received,change_due,reference,reason,actor,actor_name,created) VALUES(?,?,?,'payment','cash',11601,12000,399,'','',?,'owner',?)",
      )
      .run(entry, session, order.id, owner.user.id, issued);
    old.prepare("UPDATE local_order SET state='paid',cash_session_id=? WHERE id=?").run(session, order.id);
  } finally {
    old.close();
  }
  const updated = await openAppDatabase(oldPath, migrations, directory, '0.3.0');
  try {
    const api = new FoundationService(updated, oldPath, '0.3.0');
    const [r] = api.sales.history({ from: '2026-11-20', to: '2026-11-20' }, owner);
    expect(api.sales.detail(r!.id, owner).body).toMatchObject({
      legacy: true,
      store: 'Restaurante',
      itemsKnown: true,
      total: 11601,
      payments: [{ id: entry, changeDue: 399 }],
    });
    expect(api.sales.history({ from: '2026-11-21' }, owner)).toEqual([]);
    expect(api.sales.dashboard(owner, new Date(issued))).toMatchObject({
      day: '2026-11-20',
      count: 1,
      gross: 11601,
    });
    expect(updated.pragma('foreign_key_check')).toEqual([]);
    expect(updated.prepare('SELECT count(*) n FROM cash_entry').get()?.n).toBe(1);
  } finally {
    updated.close();
  }
  const backupDir = join(directory, 'backups', 'updates'),
    backup = openDatabase(
      join(backupDir, readdirSync(backupDir).find((n) => n.endsWith('.sqlite'))!),
      migrations.slice(0, 7),
    );
  try {
    expect(backup.prepare('SELECT id FROM cash_entry').get()?.id).toBe(entry);
  } finally {
    backup.close();
  }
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
