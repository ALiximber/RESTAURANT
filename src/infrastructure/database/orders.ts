import { sentUnits } from './preparation';
import { finishVisit } from './floor';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../domain/errors';
import { catalogUnitPrice } from '../../domain/catalog-price';
import { listedAmount, orderTotals } from '../../domain/order-totals';
import type { Identity } from '../../shared/auth';
import {
  commandSchema,
  historySchema,
  type Order,
  type OrderSummary,
  type Action,
  type Line,
} from '../../shared/orders';
import type { Connection } from './connection';

export class Orders {
  constructor(private readonly db: Connection) {}
  maintenanceBlocker() {
    return this.db.prepare("SELECT 1 FROM local_order WHERE state IN ('open','pending') LIMIT 1").get()
      ? 'Suspende los pedidos abiertos o resuelve los pendientes antes de actualizar.'
      : null;
  }
  history(input: unknown, actor: Identity) {
    const { page, state } = historySchema.parse(input);
    return this.db
      .prepare(
        `SELECT id,folio,state,updated,employee,total FROM local_order
     WHERE (? IS NULL OR state=?) AND (?=0 OR COALESCE((SELECT waiter_id FROM table_visit v WHERE v.order_id=local_order.id),employee_id)=?) ORDER BY folio DESC LIMIT 25 OFFSET ?`,
      )
      .all(
        state ?? null,
        state ?? null,
        Number(actor.user.role === 'waiter'),
        actor.user.id,
        page * 25,
      ) as unknown as OrderSummary[];
  }
  private find(id: string, actor: Identity): Order | undefined {
    const row = this.db
      .prepare(
        `SELECT id,folio,employee,employee_id AS employeeId,cash_session_id AS cashSessionId,created,updated,version,state,note,lines,rate,included,
     discount_bps AS discountBps,subtotal,discount,tax,total FROM local_order WHERE id=?`,
      )
      .get(id);
    if (!row) return;
    const serviceTable=this.db.prepare('SELECT area_name area,table_name name,waiter_id waiterId FROM table_visit WHERE order_id=?').get(id)??null;
    if (actor.user.role === 'waiter' && (serviceTable?.waiterId??row.employeeId) !== actor.user.id)
      throw new AppError('FORBIDDEN', 'Este pedido pertenece a otra persona.');
    return { ...row,serviceTable, included: Boolean(row.included), lines: JSON.parse(String(row.lines)) } as Order;
  }
  read(input: unknown, actor: Identity) {
    const order = this.find(z.string().uuid().parse(input), actor);
    if (!order) throw new AppError('CONFLICT', 'Pedido no disponible.');
    return order;
  }
  // Both callers own the write transaction. Counter orders start with their first item.
  createOpen(id:string,employeeId:string,employee:string,now:string){
    const settings = this.db
      .prepare('SELECT tax_bps,tax_included FROM restaurant WHERE singleton=1')
      .get();
    if (!settings)
      throw new AppError(
        'VALIDATION',
        'Configura el establecimiento y sus impuestos antes de abrir pedidos.',
      );
    this.db
      .prepare(
        `INSERT INTO local_order(id,employee_id,employee,created,updated,version,state,note,lines,rate,included,discount_bps,subtotal,discount,tax,total)
   VALUES(?,?,?,?,?,0,'open','','[]',?,?,0,0,0,0,0)`,
      )
      .run(
        id,
        employeeId,
        employee,
        now,
        now,
        settings.tax_bps!,
        settings.tax_included!,
      );
  }
  // The calling order or preparation command owns the write transaction.
  persist(order: Order, now: string) {
    const totals = orderTotals(order.lines, order.included, order.discountBps);
    this.db
      .prepare(
        `UPDATE local_order SET state=?,lines=?,note=?,discount_bps=?,subtotal=?,discount=?,tax=?,total=?,version=version+1,updated=? WHERE id=?`,
      )
      .run(
        order.state,
        JSON.stringify(order.lines),
        order.note,
        order.discountBps,
        totals.subtotal,
        totals.discount,
        totals.tax,
        totals.total,
        now,
        order.id,
      );
    return totals;
  }
  private snapshot(action: Extract<Action, { type: 'add' }>, defaultRate: number): Line {
    const p = this.db
      .prepare(
        `SELECT p.* FROM product p JOIN category c ON p.category_id=c.id
    WHERE p.id=? AND p.version=? AND p.active=1 AND c.active=1 AND p.available=1`,
      )
      .get(action.productId, action.productVersion);
    if (!p)
      throw new AppError('CONFLICT', 'El producto cambió o ya no está disponible. Actualiza el catálogo.');
    const options: { price: number; variants: Line['extras']; extras: Line['extras'] } = {
      price: Number(p.price),
      variants: JSON.parse(String(p.variants)),
      extras: JSON.parse(String(p.extras)),
    };
    const unit = catalogUnitPrice(options, action.variant, action.extras);
    return {
      id: randomUUID(),
      productId: action.productId,
      sku: String(p.sku),
      name: String(p.name),
      base: options.price,
      variant: options.variants.find((v) => v.name === action.variant) ?? null,
      extras: options.extras.filter((v) => action.extras.includes(v.name)),
      unit,
      listed: unit,
      rate: Number(p.tax_rate ?? defaultRate),
      quantity: 1,
      note: '',
    };
  }
  execute(input: unknown, actor: Identity) {
    const cmd = commandSchema.parse(input),
      action = cmd.action;
    const digest = createHash('sha256').update(JSON.stringify(cmd)).digest('hex');
    return this.db
      .transaction(() => {
        let order = this.find(cmd.id, actor);
        const prior = this.db.prepare('SELECT digest,actor FROM order_request WHERE id=?').get(cmd.requestId);
        if (prior) {
          if (prior.digest !== digest || prior.actor !== actor.user.id || !order)
            throw new AppError('CONFLICT', 'Identificador de operación usado.');
          return order;
        }
        if ((order?.version ?? 0) !== cmd.version)
          throw new AppError('CONFLICT', 'El pedido cambió. Recupéralo desde el historial.');
        const now = new Date().toISOString();
        if (!order) {
          if (action.type !== 'add')
            throw new AppError('VALIDATION', 'Agrega un producto para iniciar el pedido.');
          this.createOpen(cmd.id,actor.user.id,actor.user.displayName,now);
          order = this.read(cmd.id, actor);
        }
        if (order.serviceTable && actor.user.role==='cashier' && !(action.type==='state' && action.state==='pending')) throw new AppError('FORBIDDEN','Caja puede preparar y cobrar esta cuenta. El mesero administra los artículos.');
        const supervisor = actor.permissions.includes('orders.supervise');
        if (action.type === 'state') {
          if(order.cashSessionId) throw new AppError('CONFLICT','El pedido tiene cobros confirmados. Revisa los movimientos de caja.');
          const next = action.state;
          if (next === 'cancelled' && !supervisor)
            throw new AppError('FORBIDDEN', 'Se requiere autorización para cancelar.');
          if(next==='cancelled' && this.db.prepare("SELECT 1 FROM prep_line l JOIN prep_batch b ON b.id=l.batch_id WHERE b.order_id=? AND l.state NOT IN ('delivered','cancelled') LIMIT 1").get(order.id)) throw new AppError('CONFLICT','Resuelve las comandas activas antes de cancelar el pedido.');
          const valid =
            (order.state === 'open' && ['suspended', 'pending', 'cancelled'].includes(next)) ||
            (order.state === 'suspended' && ['open', 'cancelled'].includes(next)) ||
            (order.state === 'pending' && supervisor && ['open', 'cancelled'].includes(next));
          if (next === 'open' && order.state==='pending' && this.db.prepare("SELECT 1 FROM receipt WHERE order_id=? AND kind='sale'").get(order.id)) throw new AppError('CONFLICT','La venta registrada conserva sus artículos originales.');
          if (!valid || (next === 'pending' && !order.lines.length))
            throw new AppError('CONFLICT', 'Cambio de estado no permitido.');
          order.state = next;
        } else {
          if (order.state !== 'open') throw new AppError('CONFLICT', 'Primero abre el pedido.');
          if (order.discountBps && !supervisor && ['add', 'line', 'remove'].includes(action.type))
            throw new AppError(
              'FORBIDDEN',
              'Un supervisor debe modificar los artículos de un pedido con descuento.',
            );
          switch (action.type) {
            case 'add':
              if (order.lines.length >= 200)
                throw new AppError('VALIDATION', 'Máximo de 200 líneas por pedido.');
              order.lines.push(this.snapshot(action, order.rate));
              break;
            case 'line':
            case 'remove': {
              const index = order.lines.findIndex((l) => l.id === action.lineId);
              if (index < 0) throw new AppError('CONFLICT', 'Artículo no disponible.');
              const sent=sentUnits(this.db,order.id)[action.lineId]??0;
              if(sent && (action.type==='remove'|| action.quantity<sent || action.note!==order.lines[index]!.note)) throw new AppError('CONFLICT','El artículo ya se envió. Registra una corrección en su comanda.');
              if (action.type === 'remove') order.lines.splice(index, 1);
              else {
                const line = order.lines[index]!;
                line.quantity = action.quantity;
                line.listed = listedAmount(line.unit, line.quantity);
                line.note = action.note;
              }
              break;
            }
            case 'note':
              order.note = action.note;
              break;
            case 'discount':
              if (!supervisor) throw new AppError('FORBIDDEN', 'Tu rol no puede autorizar descuentos.');
              order.discountBps = action.bps;
              break;
          }
        }
        const totals=this.persist(order,now);
        if (action.type==='state' && action.state==='cancelled') finishVisit(this.db,order.id,'cancelled',actor,now);
        const change = action.type === 'state' ? action.state : action.type;
        this.db
          .prepare(
            `INSERT INTO audit_log(id,actor_id,action,entity_type,entity_id,detail_json,created_at) VALUES(?,?,?,'order',?,?,?)`,
          )
          .run(
            randomUUID(),
            actor.user.id,
            'order.' + change,
            cmd.id,
            JSON.stringify({ folio: order.folio, version: cmd.version + 1, action, total: totals.total }),
            now,
          );
        this.db
          .prepare('INSERT INTO order_request VALUES(?,?,?,?)')
          .run(cmd.requestId, cmd.id, actor.user.id, digest);
        return this.read(cmd.id, actor);
      })
      .immediate();
  }
}
