import { randomUUID } from 'node:crypto';
import type { Connection } from './connection';
import type { Method } from '../../shared/cash';
import type { Line } from '../../shared/orders';
import type { ReceiptBody, ReceiptKind, Tender } from '../../shared/receipts';
import { orderTotals } from '../../domain/order-totals';

// Caller owns the financial write transaction, including receipt and automatic job.
export function captureReceipt(db: Connection, eventId: string, legacy = false) {
  const row = db
    .prepare(
      `SELECT e.rowid seq,e.id,e.kind,e.bucket,e.amount,e.original source,e.reason,e.actor,e.actor_name employee,e.created,
 o.id orderId,o.folio,o.lines,o.subtotal,o.discount,o.tax,o.total,o.included,o.discount_bps bps,o.state
 FROM cash_entry e JOIN local_order o ON o.id=e.order_id WHERE e.id=?`,
    )
    .get(eventId);
  if (!row) return;
  const seq = Number(row.seq),
    oid = String(row.orderId),
    date = String(row.created);
  const auditSeq = legacy
    ? Number(
        db
          .prepare(
            "SELECT rowid n FROM audit_log WHERE entity_type='cash_session' AND entity_id=(SELECT session_id FROM cash_entry WHERE id=?) AND json_extract(detail_json,'$.requestId')=?",
          )
          .get(eventId, eventId)?.n ?? 0,
      )
    : 0;
  let total = Number(row.total),
    itemsKnown = true;
  if (legacy) {
    const historical = db
      .prepare(
        "SELECT json_extract(detail_json,'$.total') total FROM audit_log WHERE entity_id=? AND action LIKE 'order.%' AND (created_at<? OR (created_at=? AND rowid<=?)) ORDER BY rowid DESC LIMIT 1",
      )
      .get(oid, date, date, auditSeq);
    if (historical?.total != null) total = Number(historical.total);
    itemsKnown = !db
      .prepare(
        "SELECT 1 FROM audit_log WHERE entity_id=? AND action IN ('order.line','order.add','order.remove','order.discount') AND (created_at>? OR (created_at=? AND rowid>?)) LIMIT 1",
      )
      .get(oid, date, date, auditSeq);
  }
  const first = db.prepare("SELECT id FROM receipt WHERE order_id=? AND kind='sale'").get(oid);
  let kind: ReceiptKind, amount: number, recognized: number, payments: Tender[];
  if (row.kind === 'payment') {
    const balance = legacy
      ? total -
        Number(
          db.prepare('SELECT sum(amount) n FROM cash_entry WHERE order_id=? AND rowid<=?').get(oid, seq)?.n,
        )
      : row.state === 'paid'
        ? 0
        : 1;
    if (balance !== 0) return;
    kind = first ? 'settlement' : 'sale';
    payments = db
      .prepare(
        `SELECT e.id,e.bucket method,e.amount,e.received,e.change_due changeDue FROM cash_entry e
  WHERE e.order_id=? AND e.kind='payment' AND e.rowid<=? AND NOT EXISTS(SELECT 1 FROM cash_entry c WHERE c.original=e.id AND c.rowid<=?)
  AND NOT EXISTS(SELECT 1 FROM receipt_payment p WHERE p.entry_id=e.id) ORDER BY e.rowid`,
      )
      .all(oid, seq, seq) as unknown as Tender[];
    recognized = payments.reduce((v, p) => v + p.amount, 0);
    amount = kind === 'sale' ? total : recognized;
  } else {
    kind = row.kind as 'refund' | 'void';
    amount = Number(row.amount);
    recognized = db.prepare('SELECT 1 FROM receipt_payment WHERE entry_id=?').get(row.source!) ? amount : 0;
    payments = [{ id: eventId, method: row.bucket as Method, amount, received: null, changeDue: null }];
  }
  const store = legacy
    ? JSON.parse(
        String(
          db
            .prepare(
              "SELECT payload_json FROM sync_outbox WHERE aggregate_type='restaurant' AND created_at<=? ORDER BY aggregate_version DESC LIMIT 1",
            )
            .get(date)?.payload_json ?? '{}',
        ),
      )
    : (db
        .prepare(
          'SELECT name,address,phone,timezone,receipt_footer receiptFooter FROM restaurant WHERE singleton=1',
        )
        .get() ?? {});
  const settings = db.prepare('SELECT * FROM receipt_settings WHERE singleton=1').get()!;
  const lines: Line[] = itemsKnown ? JSON.parse(String(row.lines)) : [];
  const amounts = orderTotals(lines, Boolean(row.included), Number(row.bps));
  if (amounts.total !== total) itemsKnown = false;
  const taxes = new Map<number, number>();
  if (itemsKnown)
    for (const line of lines)
      taxes.set(
        line.rate,
        (taxes.get(line.rate) ?? 0) + orderTotals([line], Boolean(row.included), Number(row.bps)).tax,
      );
  const body: ReceiptBody = {
    store: store.name ?? 'Establecimiento histórico',
    address: store.address ?? '',
    phone: store.phone ?? '',
    footer: store.receiptFooter ?? '',
    zone: store.timezone ?? 'America/Mexico_City',
    lines: itemsKnown ? lines : [],
    subtotal: itemsKnown ? Number(row.subtotal) : null,
    discount: itemsKnown ? Number(row.discount) : null,
    tax: itemsKnown ? Number(row.tax) : null,
    total,
    taxes: [...taxes].map(([rate, tax]) => ({ rate, tax })),
    payments,
    reason: String(row.reason),
    source: row.source ? String(row.source) : null,
    legacy,
    itemsKnown,
  };
  if(!legacy && (kind==='refund' || kind==='void')){
    const part=db.prepare("SELECT p.number,v.area_name,v.table_name FROM split_entry s JOIN split_part p ON p.id=s.part_id JOIN table_visit v ON v.order_id=p.order_id WHERE s.entry_id=?").get(eventId);
    if(part){body.part='Subcuenta '+part.number;body.table=part.area_name+' · '+part.table_name;}
  }
  const id = randomUUID();
  db.prepare(
    'INSERT INTO receipt(id,order_id,folio,event_id,original,kind,issued,actor,employee,amount,recognized,body,logo) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    id,
    oid,
    row.folio!,
    eventId,
    first?.id ?? null,
    kind,
    date,
    row.actor!,
    row.employee!,
    amount,
    recognized,
    JSON.stringify(body),
    legacy ? null : settings.logo!,
  );
  for (const p of payments) db.prepare('INSERT INTO receipt_payment VALUES(?,?,?)').run(id, p.id, p.method);
  if (!legacy && settings.automatic)
    db.prepare("INSERT INTO print_job(id,receipt_id,previous,actor,employee,created,updated,printer,paper,copies,copy,attempt,status,error,digest) VALUES(?,?,NULL,?,?,?,?,?,?,1,0,1,'pending','','auto')").run(
      randomUUID(),
      id,
      row.actor!,
      row.employee!,
      date,
      date,
      settings.printer!,
      settings.paper!,
    );
}
export function migrateReceipts(db: Connection) {
  let cursor = 0;
  while (true) {
    const batch = db
      .prepare(
        'SELECT rowid seq,id FROM cash_entry WHERE rowid>? AND order_id IS NOT NULL ORDER BY rowid LIMIT 100',
      )
      .all(cursor);
    if (!batch.length) break;
    for (const e of batch) {
      captureReceipt(db, String(e.id), true);
      cursor = Number(e.seq);
    }
  }
}
