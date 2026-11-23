import { createHash, randomUUID } from 'node:crypto';
import { allocateBill } from '../../domain/split-bill';
import { AppError } from '../../domain/errors';
import type { Allocation, Subaccount } from '../../shared/split';
import { splitCommand } from '../../shared/split';
import type { Identity } from '../../shared/auth';
import type { Order } from '../../shared/orders';
import type { ReceiptBody, Tender } from '../../shared/receipts';
import type { Connection } from './connection';
import type { Orders } from './orders';

function conflict(message: string): never {
  throw new AppError('CONFLICT', message);
}
export function splitOrder(db: Connection, orders: Orders, input: unknown, actor: Identity) {
  if (!actor.permissions.includes('cash.work'))
    throw new AppError('FORBIDDEN', 'Sin permiso para dividir cuentas.');
  const q = splitCommand.parse(input),
    digest = createHash('sha256').update(JSON.stringify(q)).digest('hex');
  db.transaction(() => {
    const prior = db.prepare('SELECT actor,digest FROM split_plan WHERE request_id=?').get(q.requestId);
    if (prior) {
      if (prior.digest !== digest || prior.actor !== actor.user.id)
        conflict('Identificador de división en uso.');
      return;
    }
    const order = orders.read(q.orderId, actor);
    if (
      order.version !== q.version ||
      order.state !== 'pending' ||
      !db.prepare('SELECT id FROM table_visit WHERE order_id=? AND closed IS NULL').get(order.id)
    )
      conflict('Prepara una cuenta de mesa vigente para cobro.');
    if (db.prepare('SELECT 1 FROM cash_entry WHERE order_id=?').get(order.id))
      conflict('El pedido ya tiene movimientos de caja.');
    if (db.prepare('SELECT 1 FROM split_plan WHERE order_id=?').get(order.id))
      conflict('Esta cuenta ya tiene una división confirmada.');
    const parts = allocateBill(order, q.division);
    for (const key of ['total', 'subtotal', 'tax', 'discount'] as const) {
      if (parts.reduce((sum, part) => sum + part[key], 0) !== order[key])
        conflict('La división no cuadra con el pedido.');
    }
    const now = new Date().toISOString();
    db.prepare('INSERT INTO split_plan VALUES(?,?,?,?,?,?)').run(
      order.id,
      q.requestId,
      actor.user.id,
      now,
      digest,
      q.division.mode,
    );
    parts.forEach((p, i) =>
      db
        .prepare('INSERT INTO split_part VALUES(?,?,?,?,?)')
        .run(randomUUID(), order.id, i + 1, p.total, JSON.stringify(p)),
    );
    db.prepare('UPDATE local_order SET version=version+1,updated=? WHERE id=?').run(now, order.id);
    db.prepare(
      "INSERT INTO audit_log(id,actor_id,action,entity_type,entity_id,detail_json,created_at) VALUES(?,?,'order.split','order',?,?,?)",
    ).run(
      randomUUID(),
      actor.user.id,
      order.id,
      JSON.stringify({ requestId: q.requestId, division: q.division, totals: parts.map((p) => p.total) }),
      now,
    );
  }).immediate();
}
export function subaccounts(db: Connection, id: string, actor: Identity): Subaccount[] {
  return db
    .prepare('SELECT * FROM split_part WHERE order_id=? ORDER BY number')
    .all(id)
    .map((r) => {
      const entries = db
        .prepare(
          'SELECT e.id,e.amount FROM split_entry s JOIN cash_entry e ON e.id=s.entry_id WHERE s.part_id=? ORDER BY e.rowid',
        )
        .all(r.id!);
      const paid = entries.reduce((n, e) => n + Number(e.amount), 0);
      const receipts = db
        .prepare(
          'SELECT r.id FROM part_receipt r JOIN cash_entry e ON e.id=r.event_id WHERE part_id=? AND (? OR e.actor=?) ORDER BY r.rowid DESC',
        )
        .all(r.id!, +actor.permissions.includes('cash.supervise'), actor.user.id);
      return {
        ...(JSON.parse(String(r.allocation)) as Allocation),
        id: String(r.id),
        number: Number(r.number),
        paid,
        balance: Number(r.total) - paid,
        entries: entries.map((e) => String(e.id)),
        receipts: receipts.map((e) => String(e.id)),
      };
    });
}
export function applyPart(
  db: Connection,
  order: Order,
  partId: string,
  eventId: string,
  actor: Identity,
  now: string,
) {
  db.prepare('INSERT INTO split_entry VALUES(?,?)').run(eventId, partId);
  const p = db.prepare('SELECT * FROM split_part WHERE id=?').get(partId)!;
  if (db.prepare('SELECT balance FROM part_balance WHERE id=?').get(partId)!.balance !== 0) return;
  const payments = db
    .prepare(
      "SELECT e.id,e.bucket method,e.amount,e.received,e.change_due changeDue FROM split_entry s JOIN cash_entry e ON e.id=s.entry_id WHERE s.part_id=? AND e.kind='payment' AND NOT EXISTS(SELECT 1 FROM cash_entry c WHERE c.original=e.id) ORDER BY e.rowid",
    )
    .all(partId) as unknown as Tender[];
  const store = db.prepare('SELECT name,address,phone,receipt_footer,timezone FROM restaurant').get()!;
  const settings = db.prepare('SELECT * FROM receipt_settings').get()!;
  const body: ReceiptBody = {
    ...(JSON.parse(String(p.allocation)) as Allocation),
    store: String(store.name),
    address: String(store.address),
    phone: String(store.phone),
    zone: String(store.timezone),
    footer: String(store.receipt_footer),
    part: 'Subcuenta ' + p.number,
    table: order.serviceTable!.area + ' · ' + order.serviceTable!.name,
    payments,
    reason: '',
    source: null,
    legacy: false,
    itemsKnown: true,
  };
  const id = randomUUID();
  db.prepare('INSERT INTO part_receipt VALUES(?,?,?,?,?)').run(
    id,
    partId,
    eventId,
    JSON.stringify(body),
    settings.logo!,
  );
  if (settings.automatic)
    db.prepare(
      "INSERT INTO print_job(id,part_receipt_id,actor,employee,created,updated,printer,paper,copies,copy,attempt,status,error,digest) VALUES(?,?,?,?,?,?,?,?,1,0,1,'pending','','auto')",
    ).run(
      randomUUID(),
      id,
      actor.user.id,
      actor.user.displayName,
      now,
      now,
      settings.printer!,
      settings.paper!,
    );
}
