import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../domain/errors';
import { orderTotals } from '../../domain/order-totals';
import {
  cashCommand,
  deskQuery,
  type Desk,
  type CashSummary,
  type CashSession,
  type CashEntry,
  type CloseRecord,
  type Checkout,
  type Bucket,
  type CashAction,
} from '../../shared/cash';
import type { Identity } from '../../shared/auth';
import type { Order } from '../../shared/orders';
import type { Connection } from './connection';
import { finishVisit } from './floor';
import { captureReceipt } from './receipt-capture';
import { splitOrder,subaccounts,applyPart } from './split-billing';
import { Orders } from './orders';

const sessionSql = `SELECT s.id,s.terminal_id terminalId,t.name terminal,s.employee_id employeeId,s.employee_name employee,
 s.opened,s.closed,s.opening,s.version FROM cash_session s JOIN cash_terminal t ON t.id=s.terminal_id`;
const entrySql = `SELECT e.id,e.session_id sessionId,e.order_id orderId,o.folio,e.original,e.kind,e.bucket,e.amount,e.received,e.change_due changeDue,
 e.reference,e.reason,e.actor_name actor,e.created,r.id corrected FROM cash_entry e
 LEFT JOIN local_order o ON o.id=e.order_id LEFT JOIN cash_entry r ON r.original=e.id`;
function conflict(message: string): never {
  throw new AppError('CONFLICT', message);
}
function permission(actor: Identity, required: 'cash.work' | 'cash.supervise') {
  if (!actor.permissions.includes(required))
    throw new AppError('FORBIDDEN', 'Tu cuenta no tiene permiso para esta operación de caja.');
}
type Payment = Extract<CashAction, { orderId: string }>;
export class CashRepository {
  constructor(
    private db: Connection,
    private orders: Orders,
  ) {}
  split(input:unknown,actor:Identity){splitOrder(this.db,this.orders,input,actor);}
  maintenanceBlocker() {
    return this.db.prepare('SELECT 1 FROM cash_session WHERE closed IS NULL LIMIT 1').get()
      ? 'Cierra las sesiones de caja antes de actualizar.'
      : null;
  }
  private session(id: string, actor: Identity): CashSession {
    const row = this.db.prepare(sessionSql + ' WHERE s.id=?').get(id) as unknown as CashSession;
    if (!row) conflict('Sesión de caja desconocida.');
    if (row.employeeId !== actor.user.id) permission(actor, 'cash.supervise');
    return row;
  }
  private sessions(actor: Identity, page: number, active = false): CashSession[] {
    return this.db
      .prepare(
        sessionSql +
          ' WHERE (? OR s.employee_id=?) AND (?=0 OR s.closed IS NULL) ORDER BY s.opened DESC,s.id LIMIT ? OFFSET ?',
      )
      .all(
        +actor.permissions.includes('cash.supervise'),
        actor.user.id,
        +active,
        active ? -1 : 25,
        page * 25,
      ) as unknown as CashSession[];
  }
  private summary(s: CashSession): CashSummary {
    const totals: CashSummary = {
      cash: 0,
      card: 0,
      transfer: 0,
      income: 0,
      withdrawal: 0,
      opening: s.opening,
      expected: 0,
      operations: 0,
      pending: 0,
    };
    for (const row of this.db
      .prepare('SELECT bucket,sum(amount) net,count(*) n FROM cash_entry WHERE session_id=? GROUP BY bucket')
      .all(s.id)) {
      totals[row.bucket as Bucket] = Number(row.net);
      totals.operations += Number(row.n);
    }
    const expected =
      BigInt(s.opening) + BigInt(totals.cash) + BigInt(totals.income) + BigInt(totals.withdrawal);
    if (expected < 0n || expected > 999999999999n)
      conflict('La operación deja el efectivo esperado fuera de los límites de caja.');
    totals.expected = Number(expected);
    totals.pending = Number(
      this.db
        .prepare("SELECT count(*) n FROM local_order WHERE cash_session_id=? AND state='pending'")
        .get(s.id)?.n,
    );
    return totals;
  }
  desk(input: unknown, actor: Identity): Desk {
    permission(actor, 'cash.work');
    const q = deskQuery.parse(input);
    return this.db
      .transaction(() => {
        const active = this.sessions(actor, 0, true),
          sessions = this.sessions(actor, q.sessionsPage);
        const selected = q.sessionId ? this.session(q.sessionId, actor) : (active[0] ?? sessions[0] ?? null);
        const terminals = this.db
          .prepare(
            'SELECT t.*,EXISTS(SELECT 1 FROM cash_session s WHERE s.terminal_id=t.id AND s.closed IS NULL) occupied FROM cash_terminal t ORDER BY t.rowid',
          )
          .all() as unknown as Desk['terminals'];
        const entries = selected
          ? (this.db
              .prepare(entrySql + ' WHERE e.session_id=? ORDER BY e.rowid DESC LIMIT 25 OFFSET ?')
              .all(selected.id, q.entriesPage * 25) as unknown as CashEntry[])
          : [];
        const row = selected?.closed
          ? this.db
              .prepare(
                'SELECT c.id,c.actor_name actor,c.created,c.counted,c.difference,c.summary FROM cash_close c WHERE c.session_id=?',
              )
              .get(selected.id)
          : null;
        const closure = row ? ({ ...row, summary: JSON.parse(String(row.summary)) } as CloseRecord) : null;
        return {
          terminals,
          active,
          sessions,
          selected,
          entries,
          closure,
          summary: closure?.summary ?? (selected ? this.summary(selected) : null),
        };
      })
      .immediate();
  }
  private paid(id: string) {
    return Number(
      this.db.prepare('SELECT coalesce(sum(amount),0) paid FROM cash_entry WHERE order_id=?').get(id)?.paid,
    );
  }
  checkout(input: unknown, actor: Identity): Checkout {
    permission(actor, 'cash.work');
    const id = z.string().uuid().parse(input);
    return this.db
      .transaction(() => {
        const order = this.orders.read(id, actor),
          paid = this.paid(id);
        const entries = this.db
          .prepare(entrySql + ' WHERE e.order_id=? ORDER BY e.rowid')
          .all(id) as unknown as CashEntry[];
        const receipt = this.db.prepare("SELECT id FROM receipt WHERE order_id=? AND kind IN ('sale','settlement') AND (? OR actor=?) ORDER BY rowid DESC LIMIT 1").get(id, Number(actor.permissions.includes('cash.supervise')), actor.user.id);
        const parts=subaccounts(this.db,id,actor);
        if(order.state==='paid' && !receipt && !parts.some(p=>p.receipts.length)) throw new AppError('FORBIDDEN','Venta de otra cuenta.');
        return { parts,receiptId:receipt?String(receipt.id):null,order, paid, balance: order.total - paid, entries, active: this.sessions(actor, 0, true) };
      })
      .immediate();
  }
  private payment(a: Payment, session: CashSession, actor: Identity) {
    const order = this.orders.read(a.orderId, actor);
    if (order.state !== 'pending' || order.version !== a.version)
      conflict('El pedido cambió. Consulta de nuevo su saldo.');
    if (order.cashSessionId && order.cashSessionId !== session.id)
      conflict('Este pedido tiene abonos en otra caja.');
    const totals = orderTotals(order.lines, order.included, order.discountBps);
    if ((Object.keys(totals) as (keyof typeof totals)[]).some((k) => totals[k] !== order[k]))
      conflict('Los importes del pedido no cuadran.');
    const balance = order.total - this.paid(order.id);
    if (
      a.amount > balance ||
      (a.amount === 0 && !(order.total === 0 && a.type === 'cash' && a.received === 0))
    )
      conflict('El importe aplicado debe ser positivo y no exceder el saldo.');
    const plan=this.db.prepare('SELECT 1 FROM split_plan WHERE order_id=?').get(order.id);
    if(plan || a.partId){
      const part=this.db.prepare('SELECT balance FROM part_balance WHERE id=? AND order_id=?').get(a.partId??'',order.id);
      if(!part || a.amount>Number(part.balance)) conflict('Selecciona una subcuenta con saldo suficiente.');
    }
    if (a.type === 'cash' && a.received < a.amount) conflict('El efectivo recibido es insuficiente.');
    return { order, balance: balance - a.amount };
  }
  private setBalance(order: Order, sessionId: string, balance: number, now: string, reverse = false) {
    const paid = balance === 0 && !reverse;
    this.db
      .prepare('UPDATE local_order SET state=?,cash_session_id=?,updated=?,version=version+1 WHERE id=?')
      .run(paid ? 'paid' : 'pending', balance === order.total && !paid ? null : sessionId, now, order.id);
  }
  execute(input: unknown, actor: Identity): { sessionId: string; requestId: string } {
    permission(actor, 'cash.work');
    const cmd = cashCommand.parse(input),
      a = cmd.action;
    if (['income', 'withdrawal', 'void', 'refund'].includes(a.type)) permission(actor, 'cash.supervise');
    const digest = createHash('sha256').update(JSON.stringify(cmd)).digest('hex');
    return this.db
      .transaction(() => {
        const prior = this.db
          .prepare('SELECT actor,digest,session_id sessionId FROM cash_request WHERE id=?')
          .get(cmd.requestId);
        if (prior) {
          if (prior.actor !== actor.user.id || prior.digest !== digest)
            conflict('Esta clave de operación ya está en uso.');
          return { sessionId: String(prior.sessionId), requestId: cmd.requestId };
        }
        const now = new Date().toISOString(),
          user = actor.user.id;
        const sessionId = a.type === 'open' ? randomUUID() : a.sessionId;
        if (a.type === 'open') {
          if (!this.db.prepare('SELECT id FROM cash_terminal WHERE id=?').get(a.terminalId))
            conflict('Caja desconocida.');
          if (
            this.db
              .prepare('SELECT 1 FROM cash_session WHERE terminal_id=? AND closed IS NULL')
              .get(a.terminalId)
          )
            conflict('La caja ya está abierta.');
          this.db
            .prepare(
              'INSERT INTO cash_session(id,terminal_id,employee_id,employee_name,opened,opening) VALUES(?,?,?,?,?,?)',
            )
            .run(sessionId, a.terminalId, user, actor.user.displayName, now, a.opening);
        }
        const s = this.session(sessionId, actor);
        if (s.closed) conflict('La sesión de caja ya está cerrada.');
        if ('version' in a && !('orderId' in a) && s.version !== a.version)
          conflict('La caja cambió. Actualiza sus movimientos.');
        this.db
          .prepare('INSERT INTO cash_request(id,actor,digest,session_id) VALUES(?,?,?,?)')
          .run(cmd.requestId, user, digest, sessionId);
        const insert = this.db.prepare(
          `INSERT INTO cash_entry(id,session_id,actor,actor_name,created,kind,bucket,amount,order_id,original,received,change_due,reference,reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        );
        const head = [cmd.requestId, sessionId, user, actor.user.displayName, now];
        if ('orderId' in a) {
          const { order, balance } = this.payment(a, s, actor);
          insert.run(
            ...head,
            'payment',
            a.type,
            a.amount,
            order.id,
            null,
            a.type === 'cash' ? a.received : null,
            a.type === 'cash' ? a.received - a.amount : null,
            'reference' in a ? a.reference : '',
            '',
          );
          if(a.partId) applyPart(this.db,order,a.partId,cmd.requestId,actor,now);
          this.setBalance(order, s.id, balance, now);
          if (balance===0 && order.serviceTable) finishVisit(this.db,order.id,actor,now);
        } else if (a.type === 'income' || a.type === 'withdrawal') {
          insert.run(
            ...head,
            a.type,
            a.type,
            a.type === 'income' ? a.amount : -a.amount,
            null,
            null,
            null,
            null,
            '',
            a.reason,
          );
        } else if (a.type === 'void' || a.type === 'refund') {
          const original = this.db
            .prepare(entrySql + ' WHERE e.id=?')
            .get(a.original) as unknown as CashEntry;
          if (
            !original ||
            original.original ||
            original.corrected ||
            (a.type === 'refund' && original.kind !== 'payment')
          )
            conflict('El movimiento ya fue corregido o no admite esta operación.');
          const from = this.session(original.sessionId, actor);
          if (!from.closed && from.id !== s.id)
            conflict('Selecciona la sesión abierta del movimiento original.');
          if (original.orderId) {
            const order = this.orders.read(original.orderId, actor);
            if (order.state !== 'paid' && order.state !== 'pending')
              conflict('El pedido ya no admite la corrección.');
            if (order.state === 'pending' && order.cashSessionId && order.cashSessionId !== s.id)
              conflict('Otro turno tiene el saldo de este pedido.');
            const balance = order.total - this.paid(order.id) + original.amount;
            if (balance < 0 || balance > order.total) conflict('La reversión no cuadra con el pedido.');
            this.setBalance(order, s.id, balance, now, true);
          }
          insert.run(
            ...head,
            a.type,
            original.bucket,
            -original.amount,
            original.orderId,
            original.id,
            null,
            null,
            '',
            a.reason,
          );
          this.db.prepare('INSERT INTO split_entry SELECT ?,part_id FROM split_entry WHERE entry_id=?').run(cmd.requestId,original.id);
        }
        if ('orderId' in a || a.type === 'void' || a.type === 'refund') captureReceipt(this.db,cmd.requestId);
        const summary = this.summary(s);
        if (a.type === 'close') {
          if (summary.pending)
            conflict('Completa o revierte los pagos parciales de esta caja antes del cierre.');
          this.db
            .prepare(
              'INSERT INTO cash_close(id,session_id,actor,actor_name,created,summary,counted,difference) VALUES(?,?,?,?,?,?,?,?)',
            )
            .run(
              cmd.requestId,
              s.id,
              user,
              actor.user.displayName,
              now,
              JSON.stringify(summary),
              a.counted,
              a.counted - summary.expected,
            );
          this.db.prepare('UPDATE cash_session SET closed=?,version=version+1 WHERE id=?').run(now, s.id);
        }
        if (a.type !== 'open' && a.type !== 'close')
          this.db.prepare('UPDATE cash_session SET version=version+1 WHERE id=?').run(s.id);
        this.db
          .prepare(
            `INSERT INTO audit_log(id,actor_id,action,entity_type,entity_id,detail_json,created_at) VALUES(?,?,?,'cash_session',?,?,?)`,
          )
          .run(
            randomUUID(),
            user,
            'cash.' + a.type,
            s.id,
            JSON.stringify({ requestId: cmd.requestId, ...a }),
            now,
          );
        return { sessionId: s.id, requestId: cmd.requestId };
      })
      .immediate();
  }
}
