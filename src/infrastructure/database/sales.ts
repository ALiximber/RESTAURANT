import { z } from 'zod';
import type { Identity } from '../../shared/auth';
import type { ReceiptDetail, Dashboard, SaleRow, PrintSettings } from '../../shared/receipts';
import { salesQuery } from '../../shared/receipts';
import type { Connection } from './connection';
import { AppError } from '../../domain/errors';
export function requireSales(actor: Identity) {
  if (!actor.permissions.includes('cash.work'))
    throw new AppError('FORBIDDEN', 'Sin permiso para consultar ventas.');
}
const cols = `r.id,r.order_id orderId,r.folio,r.kind,r.issued,r.employee,r.amount,r.original,EXISTS(SELECT 1 FROM receipt c WHERE c.original=r.id AND c.kind IN ('refund','void')) affected`;
export const jobCols =
  'id,coalesce(receipt_id,part_receipt_id) receiptId,previous,printer,paper,copies,copy,attempt,status,error,created,employee';
const scope = '(? OR r.actor=?)';
function scopeArgs(actor: Identity) {
  return [Number(actor.permissions.includes('cash.supervise')), actor.user.id];
}
export function localDay(date: Date, zone: string) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}
function midnight(day: string, zone: string, following = false) {
  let date = Date.parse(day + 'T00:00:00Z');
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== day)
    throw new AppError('VALIDATION', 'Fecha inválida.');
  if (following) date += 86400000;
  const target = new Date(date).toISOString().slice(0, 10);
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  let low = date - 86400000,
    high = date + 86400000;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (format.format(mid) < target) low = mid + 1;
    else high = mid;
  }
  return new Date(low).toISOString();
}
export class Sales {
  constructor(private db: Connection) {}
  zone() {
    return String(
      this.db.prepare('SELECT timezone FROM restaurant WHERE singleton=1').get()?.timezone ??
        'America/Mexico_City',
    );
  }
  settings(): PrintSettings {
    return this.db
      .prepare(
        'SELECT s.printer,s.paper,s.automatic,l.image logo,s.version FROM receipt_settings s LEFT JOIN receipt_logo l ON l.id=s.logo',
      )
      .all()
      .map((s) => ({ ...s, automatic: Boolean(s.automatic) }))[0] as PrintSettings;
  }
  history(input: unknown, actor: Identity): SaleRow[] {
    requireSales(actor);
    const q = salesQuery.parse(input),
      zone = this.zone(),
      filters = [scope],
      args: (string | number)[] = scopeArgs(actor);
    if (q.from && q.to && q.from > q.to) throw new AppError('VALIDATION', 'Revisa el intervalo de fechas.');
    if (q.from) {
      filters.push('r.issued>=?');
      args.push(midnight(q.from, zone));
    }
    if (q.to) {
      filters.push('r.issued<?');
      args.push(midnight(q.to, zone, true));
    }
    if (q.folio) {
      filters.push('r.folio=?');
      args.push(q.folio);
    }
    if (q.employee) {
      filters.push('instr(lower(r.employee),lower(?))>0');
      args.push(q.employee);
    }
    if (q.method) {
      filters.push('EXISTS(SELECT 1 FROM receipt_payment p WHERE p.receipt_id=r.id AND p.method=?)');
      args.push(q.method);
    }
    if (q.kind === 'affected')
      filters.push(
        "r.kind='sale' AND EXISTS(SELECT 1 FROM receipt c WHERE c.original=r.id AND c.kind IN ('refund','void'))",
      );
    else if (q.kind) {
      filters.push('r.kind=?');
      args.push(q.kind);
    }
    return this.db
      .prepare(
        'SELECT ' +
          cols +
          ' FROM receipt r WHERE ' +
          filters.join(' AND ') +
          ' ORDER BY r.issued DESC,r.rowid DESC LIMIT 25 OFFSET ?',
      )
      .all(...args, q.page * 25) as unknown as SaleRow[];
  }
  detail(id: unknown, actor: Identity): ReceiptDetail {
    requireSales(actor);
    const row = this.db
      .prepare(
        'SELECT ' +
          cols +
          ',r.body,l.image logo,s.paper FROM receipt_document r LEFT JOIN receipt_logo l ON l.id=r.logo CROSS JOIN receipt_settings s WHERE r.id=? AND ' +
          scope,
      )
      .get(z.string().uuid().parse(id), ...scopeArgs(actor));
    if (!row) throw new AppError('FORBIDDEN', 'Comprobante no disponible para tu cuenta.');
    const related = this.db
      .prepare(
        'SELECT ' +
          cols + ",json_extract(r.body,'$.part') partLabel" +
          ' FROM receipt_document r WHERE r.order_id=? AND r.id<>? AND ' +
          scope +
          ' ORDER BY r.issued DESC,r.id LIMIT 100',
      )
      .all(row.orderId!, row.id!, ...scopeArgs(actor));
    const jobs = this.db
      .prepare('SELECT ' + jobCols + ' FROM print_job WHERE coalesce(receipt_id,part_receipt_id)=? ORDER BY rowid DESC LIMIT 20')
      .all(row.id!);
    return { ...row, related, jobs, body: JSON.parse(String(row.body)) } as unknown as ReceiptDetail;
  }
  dashboard(actor: Identity, now = new Date()): Dashboard {
    requireSales(actor);
    const zone = this.zone(),
      day = localDay(now, zone),
      from = midnight(day, zone),
      to = midnight(day, zone, true);
    const result = this.db
      .prepare(
        `SELECT coalesce(sum(CASE WHEN kind='sale' THEN amount ELSE 0 END),0) gross,
  coalesce(sum(kind='sale'),0) count,coalesce(sum(CASE WHEN kind='refund' THEN -recognized ELSE 0 END),0) refund,
  coalesce(sum(CASE WHEN kind='void' THEN -recognized ELSE 0 END),0) voided,coalesce(sum(CASE WHEN kind='settlement' THEN recognized ELSE 0 END),0) restored,
  coalesce(sum(recognized),0) net FROM receipt r WHERE issued>=? AND issued<? AND ` + scope,
      )
      .get(from, to, ...scopeArgs(actor))!;
    const methods = { cash: 0, card: 0, transfer: 0 };
    for (const row of this.db
      .prepare(
        'SELECT bucket,sum(amount) n FROM cash_entry WHERE order_id IS NOT NULL AND created>=? AND created<? AND (? OR actor=?) GROUP BY bucket',
      )
      .all(from, to, ...scopeArgs(actor)))
      methods[row.bucket as keyof typeof methods] = Number(row.n);
    const count = BigInt(Number(result.count)),
      gross = BigInt(Number(result.gross));
    return {
      ...result,
      day,
      methods,
      average: count ? Number((2n * gross + count) / (2n * count)) : 0,
      pending: Number(
        this.db
          .prepare("SELECT count(*) n FROM local_order WHERE state IN ('open','suspended','pending')")
          .get()?.n,
      ),
      openCash: Number(
        this.db
          .prepare('SELECT count(*) n FROM cash_session WHERE closed IS NULL AND (? OR employee_id=?)')
          .get(...scopeArgs(actor))?.n,
      ),
      recent: this.history({ from: day, to: day, kind: 'sale' }, actor).slice(0, 5),
    } as Dashboard;
  }
}
