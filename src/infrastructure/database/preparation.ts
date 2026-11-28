import { createHash, randomUUID } from 'node:crypto';
import { finishVisit } from './floor';
import { AppError } from '../../domain/errors';
import type { Identity, Permission } from '../../shared/auth';
import {
  eventsQuery,
  prepCommand,
  prepQuery,
  type Batch,
  type PrepAction,
  type PrepEvent,
  type PrepPage,
  type PrepState,
} from '../../shared/preparation';
import type { Connection } from './connection';
import type { Orders } from './orders';
import { listedAmount } from '../../domain/order-totals';
const scope = '(? OR COALESCE(v.waiter_id,o.employee_id)=?)';
const joins = ' JOIN local_order o ON o.id=b.order_id LEFT JOIN table_visit v ON v.order_id=o.id ';
const scopeArgs = (actor: Identity) => [Number(actor.user.role !== 'waiter'), actor.user.id];
function requireAccess(actor: Identity, p: Permission) {
  if (!actor.permissions.includes(p))
    throw new AppError('FORBIDDEN', 'Tu cuenta no tiene permiso para esta operación de preparación.');
}
function conflict(text: string): never {
  throw new AppError('CONFLICT', text);
}
export function sentUnits(db: Connection, orderId: string): Record<string, number> {
  return Object.fromEntries(
    db
      .prepare(
        'SELECT l.source,sum(l.quantity) n FROM prep_batch b JOIN prep_line l ON l.batch_id=b.id WHERE b.order_id=? AND l.deducted=0 GROUP BY l.source',
      )
      .all(orderId)
      .map((r) => [String(r.source), Number(r.n)]),
  );
}
import type { LanEventKind } from '../../shared/lan';
export class Preparation {
  constructor(
    private db: Connection,
    private orders: Orders,
    private changed: (orderId: string, kind?: LanEventKind) => void = () => {},
  ) {}
  maintenanceBlocker() {
    return this.db
      .prepare("SELECT 1 FROM prep_line WHERE state IN ('waiting','cooking','ready') LIMIT 1")
      .get()
      ? 'Resuelve las comandas activas antes de actualizar.'
      : null;
  }
  page(input: unknown, actor: Identity): PrepPage {
    requireAccess(actor, 'prep.read');
    const q = prepQuery.parse(input);
    return this.db
      .transaction(() => {
        if (
          q.orderId &&
          !this.db
            .prepare(
              'SELECT 1 FROM local_order o LEFT JOIN table_visit v ON v.order_id=o.id WHERE o.id=? AND ' +
                scope,
            )
            .get(q.orderId, ...scopeArgs(actor))
        )
          throw new AppError('FORBIDDEN', 'Pedido no disponible.');
        const filters = [scope],
          args = scopeArgs(actor);
        if (q.orderId) {
          filters.push('o.id=?');
          args.push(q.orderId);
        }
        if (q.active)
          filters.push(
            "EXISTS(SELECT 1 FROM prep_line x WHERE x.batch_id=b.id AND x.state NOT IN ('delivered','cancelled'))",
          );
        const headers = this.db
          .prepare(
            `SELECT b.id,o.id orderId,o.folio,b.seq,b.opened,b.actor_name actor,b.area,b.table_name tableName,v.area_name currentArea,(v.table_name || coalesce((SELECT ' + ' || peer.area_name || ' · ' || peer.table_name FROM table_visit peer WHERE peer.joined_id=v.joined_id AND peer.id<>v.id),'')) currentTable,v.closed,b.order_note orderNote FROM prep_batch b` +
              joins +
              ' WHERE ' +
              filters.join(' AND ') +
              ' ORDER BY b.rowid DESC LIMIT 11 OFFSET ?',
          )
          .all(...args, q.page * 10);
        const batches = headers.slice(0, 10).map((h) => ({
          ...h,
          lines: this.db
            .prepare(
              'SELECT id,source,quantity,snapshot,note,state,version,request FROM prep_line WHERE batch_id=? ORDER BY rowid',
            )
            .all(h.id!)
            .map((l) => ({ ...l, snapshot: JSON.parse(String(l.snapshot)) })),
        })) as unknown as Batch[];
        return { batches, more: headers.length > 10, sent: q.orderId ? sentUnits(this.db, q.orderId) : {} };
      })
      .deferred();
  }
  private line(id: string, actor: Identity) {
    const line = this.db
      .prepare(
        'SELECT l.*,b.order_id orderId FROM prep_line l JOIN prep_batch b ON b.id=l.batch_id' +
          joins +
          ' WHERE l.id=? AND ' +
          scope,
      )
      .get(id, ...scopeArgs(actor));
    if (!line) throw new AppError('FORBIDDEN', 'Artículo de comanda no disponible.');
    return line;
  }
  events(input: unknown, actor: Identity): PrepEvent[] {
    requireAccess(actor, 'prep.read');
    const q = eventsQuery.parse(input);
    return this.db
      .transaction(() => {
        this.line(q.lineId, actor);
        return this.db
          .prepare(
            'SELECT at,actor_name actor,kind,detail FROM prep_event WHERE line_id=? ORDER BY rowid DESC LIMIT 25 OFFSET ?',
          )
          .all(q.lineId, q.page * 25)
          .map((r) => ({ ...r, detail: JSON.parse(String(r.detail)) })) as unknown as PrepEvent[];
      })
      .deferred();
  }
  write(input: unknown, actor: Identity) {
    const { requestId, action: a } = prepCommand.parse(input);
    const permission: Permission =
      a.type === 'send'
        ? 'prep.send'
        : a.type === 'group'
          ? 'prep.cook'
          : a.type === 'request'
            ? 'prep.serve'
            : a.type === 'advance'
              ? a.target === 'delivered'
                ? 'prep.serve'
                : 'prep.cook'
              : 'prep.manage';
    requireAccess(actor, permission);
    const digest = createHash('sha256').update(JSON.stringify(a)).digest('hex');
    const changedOrder = this.db
      .transaction(() => {
        const prior = this.db.prepare('SELECT digest,actor FROM prep_request WHERE id=?').get(requestId);
        if (prior) {
          if (prior.digest !== digest || prior.actor !== actor.user.id)
            conflict('Identificador de operación en uso.');
          return;
        }
        const now = new Date().toISOString();
        let orderId: string;
        if (a.type === 'send') {
          this.send(a, actor, now);
          orderId = a.orderId;
        } else if (a.type === 'group') {
          const batch = this.db.prepare('SELECT order_id FROM prep_batch WHERE id=?').get(a.batchId);
          if (!batch) conflict('Comanda no disponible.');
          orderId = String(batch.order_id);
          for (const item of a.items) {
            if (
              this.db.prepare('SELECT batch_id FROM prep_line WHERE id=?').get(item.lineId)?.batch_id !==
              a.batchId
            )
              conflict('El artículo no pertenece a esta comanda.');
            this.change({ type: 'advance', ...item, target: a.target }, actor, now);
          }
        } else orderId = this.change(a, actor, now);
        this.db.prepare('INSERT INTO prep_request VALUES(?,?,?)').run(requestId, actor.user.id, digest);
        this.db
          .prepare(
            "INSERT INTO audit_log(id,actor_id,action,entity_type,entity_id,detail_json,created_at) VALUES(?,?,?,'preparation',?,?,?)",
          )
          .run(
            randomUUID(),
            actor.user.id,
            'prep.' + a.type,
            a.type === 'send' ? a.orderId : a.type === 'group' ? a.batchId : a.lineId,
            JSON.stringify({ requestId, ...a }),
            now,
          );
        return orderId;
      })
      .immediate();
    if (changedOrder) {
      const eventKind: LanEventKind =
        a.type === 'send'
          ? 'prep.created'
          : (a.type === 'advance' || a.type === 'group') && a.target === 'ready'
            ? 'prep.ready'
            : 'prep.updated';
      this.changed(changedOrder, eventKind);
    }
  }
  private record(id: string, actor: Identity, now: string, kind: string, detail: PrepEvent['detail']) {
    this.db
      .prepare('INSERT INTO prep_event VALUES(?,?,?,?,?,?,?)')
      .run(randomUUID(), id, now, actor.user.id, actor.user.displayName, kind, JSON.stringify(detail));
  }
  private send(a: Extract<PrepAction, { type: 'send' }>, actor: Identity, now: string) {
    const o = this.orders.read(a.orderId, actor);
    if (o.state !== 'open' || o.version !== a.version)
      conflict('Recupera la versión actual del pedido abierto para enviar.');
    const sent = sentUnits(this.db, o.id),
      batch = randomUUID();
    const pending = o.lines
      .map((line) => ({ line, quantity: line.quantity - (sent[line.id] ?? 0) }))
      .filter((x) => x.quantity > 0);
    if (!pending.length) conflict('No hay artículos nuevos para enviar.');
    this.db
      .prepare(
        'INSERT INTO prep_batch(id,order_id,seq,order_version,opened,actor,actor_name,area,table_name,order_note) SELECT ?,?,COALESCE(MAX(seq),0)+1,?,?,?,?,?,?,? FROM prep_batch WHERE order_id=?',
      )
      .run(
        batch,
        o.id,
        o.version,
        now,
        actor.user.id,
        actor.user.displayName,
        o.serviceTable?.area ?? null,
        o.serviceTable?.name ?? null,
        o.note,
        o.id,
      );
    for (const { line, quantity } of pending) {
      const id = randomUUID(),
        snapshot = {
          productId: line.productId,
          sku: line.sku,
          name: line.name,
          variant: line.variant?.name ?? null,
          extras: line.extras.map((e) => e.name),
          note: line.note,
        };
      this.db
        .prepare(
          `INSERT INTO prep_line(id,batch_id,source,quantity,snapshot,note,station_id) VALUES(?,?,?,?,?,?,(SELECT coalesce(pr.station,cr.station) FROM product p LEFT JOIN kitchen_product pr ON pr.id=p.id LEFT JOIN kitchen_category cr ON cr.id=p.category_id WHERE p.id=?))`,
        )
        .run(id, batch, line.id, quantity, JSON.stringify(snapshot), line.note, line.productId);
      this.record(id, actor, now, 'send', { to: 'waiting', note: line.note });
    }
  }
  private change(a: Exclude<PrepAction, { type: 'send' | 'group' }>, actor: Identity, now: string) {
    const l = this.line(a.lineId, actor),
      state = l.state as PrepState;
    if (l.version !== a.version || state === 'cancelled' || state === 'delivered')
      conflict('El artículo cambió o ya está cerrado. Actualiza las comandas.');
    let next: PrepState = state,
      note = String(l.note),
      request = String(l.request),
      deduct = false;
    const detail: PrepEvent['detail'] = { from: state };
    if (a.type === 'advance') {
      const allowed = { waiting: 'cooking', cooking: 'ready', ready: 'delivered' } as const;
      if (request || allowed[state] !== a.target)
        conflict('Transición no permitida o solicitud pendiente.');
      next = a.target;
    } else {
      detail.reason = a.reason;
      if (a.type === 'request') {
        if (request) conflict('Ya existe una solicitud pendiente.');
        request = a.reason;
      }
      if (a.type === 'dismiss') {
        if (!request) conflict('No hay solicitud que resolver.');
        request = '';
      }
      if (a.type === 'amend') {
        if (state === 'ready' || a.note === note)
          conflict('Solo puedes corregir una instrucción distinta antes de marcar listo.');
        detail.oldNote = note;
        note = a.note;
        detail.note = note;
        request = '';
      }
      if (a.type === 'cancel') {
        deduct = a.deduct;
        if (deduct) {
          const order = this.orders.read(String(l.orderId), actor);
          if (
            order.state !== 'open' ||
            order.cashSessionId ||
            this.db.prepare('SELECT 1 FROM cash_entry WHERE order_id=? LIMIT 1').get(order.id)
          )
            conflict('Para descontar unidades se requiere un pedido abierto sin movimientos de cobro.');
          const item = order.lines.find((row) => row.id === l.source);
          if (!item || item.quantity < Number(l.quantity))
            conflict('Las cantidades del pedido no coinciden.');
          item.quantity -= Number(l.quantity);
          item.listed = listedAmount(item.unit, item.quantity);
          order.lines = order.lines.filter((row) => row.quantity > 0);
          this.orders.persist(order, now);
        }
        next = 'cancelled';
        request = '';
        detail.deduct = deduct;
      }
    }
    this.db
      .prepare('UPDATE prep_line SET state=?,note=?,request=?,deducted=?,version=version+1 WHERE id=?')
      .run(next, note, request, +deduct, a.lineId);
    this.record(a.lineId, actor, now, a.type, { ...detail, to: next });
    if(next==='cancelled' || next==='delivered') finishVisit(this.db,String(l.orderId),actor,now);
    return String(l.orderId);
  }
}
