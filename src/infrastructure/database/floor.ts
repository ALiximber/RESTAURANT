import { randomUUID, createHash } from 'node:crypto';
import { AppError } from '../../domain/errors';
import type { Identity, Permission } from '../../shared/auth';
import { floorCommand, type FloorAction, type FloorPlan, type Area, type Table } from '../../shared/floor';
import type { Connection } from './connection';
import type { Orders } from './orders';

function requireAccess(actor: Identity, permission: Permission) {
  if (!actor.permissions.includes(permission))
    throw new AppError('FORBIDDEN', 'Tu cuenta no tiene permiso para esta operación de mesas.');
}
function conflict(message: string): never {
  throw new AppError('CONFLICT', message);
}
function audit(db: Connection, actor: Identity, id: string, action: string, detail: object, now: string) {
  db.prepare(
    "INSERT INTO audit_log(id,actor_id,action,entity_type,entity_id,detail_json,created_at) VALUES(?,?,?,'floor',?,?,?)",
  ).run(randomUUID(), actor.user.id, 'floor.' + action, id, JSON.stringify(detail), now);
}
// Called inside the existing payment or cancellation transaction. Reversals never reactivate a past visit.
export function finishVisit(db: Connection, orderId: string, actor: Identity, now: string) {
  const source = db
    .prepare('SELECT joined_id FROM table_visit WHERE order_id=? AND closed IS NULL')
    .get(orderId);
  if (!source) return;
  const visits = db
    .prepare(
      'SELECT v.order_id,o.state FROM table_visit v JOIN local_order o ON o.id=v.order_id WHERE v.closed IS NULL AND (v.order_id=? OR v.joined_id=?)',
    )
    .all(orderId, source.joined_id!);
  for (const v of visits) {
    if (v.state !== 'paid' && v.state !== 'cancelled') return;
    if (
      db
        .prepare(
          "SELECT 1 FROM prep_line l JOIN prep_batch b ON b.id=l.batch_id WHERE b.order_id=? AND l.state NOT IN ('delivered','cancelled') LIMIT 1",
        )
        .get(v.order_id!)
    )
      return;
  }
  for (const v of visits)
    closeVisit(db, String(v.order_id), v.state === 'paid' ? 'paid' : 'cancelled', actor, now);
}
function closeVisit(
  db: Connection,
  orderId: string,
  outcome: 'paid' | 'cancelled',
  actor: Identity,
  now: string,
) {
  const visit = db
    .prepare('SELECT id,table_id FROM table_visit WHERE order_id=? AND closed IS NULL')
    .get(orderId);
  if (!visit) return;
  db.prepare('UPDATE table_visit SET closed=?,outcome=? WHERE id=?').run(now, outcome, visit.id!);
  db.prepare('UPDATE dining_table SET version=version+1 WHERE id=?').run(visit.table_id!);
  audit(db, actor, String(visit.table_id), 'close', { visit: visit.id, orderId, outcome }, now);
}
export class Floor {
  constructor(
    private db: Connection,
    private orders: Orders,
  ) {}
  maintenanceBlocker() {
    return this.db.prepare('SELECT 1 FROM table_visit WHERE closed IS NULL LIMIT 1').get()
      ? 'Finaliza las mesas ocupadas antes de actualizar.'
      : null;
  }
  plan(actor: Identity): FloorPlan {
    requireAccess(actor, 'floor.read');
    const manage = actor.permissions.includes('floor.manage');
    return this.db
      .transaction(() => {
        const areas = this.db
          .prepare(
            'SELECT id,name,description,position,active,version FROM dining_area WHERE active OR ? ORDER BY position,name_key,id',
          )
          .all(+manage)
          .map((r) => ({ ...r, active: !!r.active })) as Area[];
        const tables = this.db
          .prepare(
            `SELECT t.id,t.name,t.area_id areaId,t.capacity,t.position,t.active,t.out_of_service outOfService,t.version,
   CASE WHEN t.out_of_service OR NOT t.active OR NOT a.active THEN 'out' WHEN v.bill_requested IS NOT NULL THEN 'bill' WHEN v.id IS NOT NULL THEN 'occupied' ELSE 'free' END state,
   (o.state='open' AND v.bill_requested IS NULL AND NOT EXISTS(SELECT 1 FROM cash_entry e WHERE e.order_id=o.id)) movable,
   peer.table_name joined,v.split_requested splitRequested,
   (o.state IN ('open','pending') AND v.split_requested IS NULL AND NOT EXISTS(SELECT 1 FROM cash_entry e WHERE e.order_id=o.id) AND NOT EXISTS(SELECT 1 FROM split_plan p WHERE p.order_id=o.id)) canRequestSplit,
   (SELECT json_group_array(json_object('number',p.number,'balance',p.balance) ORDER BY p.number) FROM part_balance p WHERE p.order_id=v.order_id) balances,
   o.version orderVersion,v.order_id orderId,o.folio,o.total,v.guests,v.waiter_id waiterId,v.waiter_name waiter,v.opened
   FROM dining_table t JOIN dining_area a ON a.id=t.area_id LEFT JOIN table_visit v ON v.table_id=t.id AND v.closed IS NULL LEFT JOIN table_visit peer ON peer.joined_id=v.joined_id AND peer.id<>v.id LEFT JOIN local_order o ON o.id=v.order_id
   WHERE ? OR (a.active AND t.active) ORDER BY t.position,t.name_key,t.id`,
          )
          .all(+manage)
          .map((r) => {
            const own = actor.user.role !== 'waiter' || r.waiterId === actor.user.id;
            const { balances, ...table } = r;
            return {
              ...table,
              parts: own ? JSON.parse(String(balances)) : [],
              splitRequested: own && !!r.splitRequested,
              canRequestSplit: own && !!r.canRequestSplit,
              movable: manage && !r.joined && Boolean(r.movable),
              active: !!r.active,
              outOfService: !!r.outOfService,
              ...(own
                ? {}
                : {
                    orderVersion: undefined,
                    orderId: null,
                    folio: null,
                    total: null,
                    guests: null,
                    waiterId: null,
                    waiter: null,
                    opened: null,
                  }),
            };
          }) as Table[];
        const waiters = this.db
          .prepare(
            "SELECT id,display_name name FROM app_user WHERE role_id='waiter' AND active AND (? OR id=?) ORDER BY display_name,id",
          )
          .all(+manage, actor.user.id) as FloorPlan['waiters'];
        return { areas, tables, waiters };
      })
      .immediate();
  }
  write(input: unknown, actor: Identity) {
    const { requestId, action: a } = floorCommand.parse(input);
    requireAccess(actor, a.type === 'open' || a.type === 'bill' ? 'floor.serve' : 'floor.manage');
    const digest = createHash('sha256').update(JSON.stringify(a)).digest('hex');
    this.db
      .transaction(() => {
        const prior = this.db.prepare('SELECT actor,digest FROM floor_request WHERE id=?').get(requestId);
        if (prior) {
          if (prior.actor !== actor.user.id || prior.digest !== digest)
            conflict('Identificador de operación en uso.');
          return;
        }
        const now = new Date().toISOString();
        if (a.type === 'area') this.saveArea(a);
        else if (a.type === 'table') this.saveTable(a);
        else if (a.type === 'join') this.join(a, actor, now);
        else if (a.type === 'move') this.move(a, actor, now);
        else this.serve(a, actor, now);
        if (a.type === 'area' || a.type === 'table') audit(this.db, actor, a.id, a.type, a, now);
        this.db.prepare('INSERT INTO floor_request VALUES(?,?,?)').run(requestId, actor.user.id, digest);
      })
      .immediate();
  }
  private saveArea(a: Extract<FloorAction, { type: 'area' }>) {
    const current = this.db.prepare('SELECT version FROM dining_area WHERE id=?').get(a.id);
    if ((current?.version ?? 0) !== a.version) conflict('El área cambió. Actualiza el plano.');
    const key = a.name.toLocaleLowerCase('es-MX');
    if (this.db.prepare('SELECT 1 FROM dining_area WHERE name_key=? AND id<>?').get(key, a.id))
      conflict('Ya existe un área con ese nombre.');
    if (
      !a.active &&
      this.db
        .prepare(
          'SELECT 1 FROM table_visit v JOIN dining_table t ON t.id=v.table_id WHERE t.area_id=? AND v.closed IS NULL LIMIT 1',
        )
        .get(a.id)
    )
      conflict('El área tiene mesas ocupadas.');
    this.db
      .prepare(
        `INSERT INTO dining_area(id,name,name_key,description,position,active,version) VALUES(?,?,?,?,?,?,1)
   ON CONFLICT(id) DO UPDATE SET name=excluded.name,name_key=excluded.name_key,description=excluded.description,position=excluded.position,active=excluded.active,version=dining_area.version+1`,
      )
      .run(a.id, a.name, key, a.description, a.position, +a.active);
  }
  private saveTable(a: Extract<FloorAction, { type: 'table' }>) {
    const current = this.db.prepare('SELECT version,area_id FROM dining_table WHERE id=?').get(a.id);
    if ((current?.version ?? 0) !== a.version) conflict('La mesa cambió. Actualiza el plano.');
    if (this.db.prepare('SELECT 1 FROM table_visit WHERE table_id=? AND closed IS NULL').get(a.id))
      conflict('Finaliza la ocupación antes de editar la mesa.');
    const area = this.db.prepare('SELECT active FROM dining_area WHERE id=?').get(a.areaId);
    if (!area || (!area.active && current?.area_id !== a.areaId)) conflict('Selecciona un área activa.');
    const key = a.name.toLocaleLowerCase('es-MX');
    if (
      this.db
        .prepare('SELECT 1 FROM dining_table WHERE area_id=? AND name_key=? AND id<>?')
        .get(a.areaId, key, a.id)
    )
      conflict('Ya existe una mesa con ese nombre en el área.');
    this.db
      .prepare(
        `INSERT INTO dining_table(id,area_id,name,name_key,capacity,position,active,out_of_service,version) VALUES(?,?,?,?,?,?,?,?,1)
   ON CONFLICT(id) DO UPDATE SET area_id=excluded.area_id,name=excluded.name,name_key=excluded.name_key,capacity=excluded.capacity,position=excluded.position,active=excluded.active,out_of_service=excluded.out_of_service,version=dining_table.version+1`,
      )
      .run(a.id, a.areaId, a.name, key, a.capacity, a.position, +a.active, +a.outOfService);
  }
  private join(a: Extract<FloorAction, { type: 'join' }>, actor: Identity, now: string) {
    if (a.id === a.destination) conflict('Selecciona dos mesas distintas.');
    const query = this.db
      .prepare(`SELECT v.*,o.folio FROM table_visit v JOIN dining_table t ON t.id=v.table_id JOIN local_order o ON o.id=v.order_id
      WHERE t.id=? AND t.version=? AND o.version=? AND v.closed IS NULL AND v.joined_id IS NULL AND v.bill_requested IS NULL AND o.state='open' AND NOT EXISTS(SELECT 1 FROM cash_entry e WHERE e.order_id=o.id)`);
    const first = query.get(a.id, a.version, a.sourceOrderVersion),
      second = query.get(a.destination, a.destinationVersion, a.destinationOrderVersion);
    if (!first || !second)
      conflict('Actualiza las mesas. Se requieren dos servicios abiertos sin cobros ni uniones previas.');
    const group = randomUUID();
    this.db.prepare('INSERT INTO joined_service VALUES(?,?,?)').run(group, actor.user.id, now);
    for (const v of [first, second]) {
      this.db.prepare('UPDATE table_visit SET joined_id=? WHERE id=?').run(group, v.id!);
      this.db.prepare('UPDATE dining_table SET version=version+1 WHERE id=?').run(v.table_id!);
      this.db
        .prepare('UPDATE local_order SET version=version+1,updated=? WHERE id=?')
        .run(now, v.order_id!);
    }
    audit(
      this.db,
      actor,
      a.id,
      'join',
      {
        group,
        services: [first, second].map((v) => ({
          visit: v.id,
          order: v.order_id,
          folio: v.folio,
          area: v.area_name,
          table: v.table_name,
        })),
      },
      now,
    );
  }
  private move(a: Extract<FloorAction, { type: 'move' }>, actor: Identity, now: string) {
    const source = this.db
      .prepare(
        `SELECT v.* FROM table_visit v JOIN dining_table t ON t.id=v.table_id JOIN local_order o ON o.id=v.order_id
     WHERE t.id=? AND t.version=? AND v.closed IS NULL AND v.bill_requested IS NULL AND o.state='open'
     AND NOT EXISTS(SELECT 1 FROM cash_entry e WHERE e.order_id=v.order_id)`,
      )
      .get(a.id, a.version);
    if (!source || source.joined_id) conflict('La mesa cambió o el pedido ya está en proceso de cobro.');
    const target = this.db
      .prepare(
        `SELECT t.name,a.name area FROM dining_table t JOIN dining_area a ON a.id=t.area_id
     WHERE t.id=? AND t.version=? AND t.active AND a.active AND NOT t.out_of_service AND t.capacity>=?
     AND NOT EXISTS(SELECT 1 FROM table_visit v WHERE v.table_id=t.id AND v.closed IS NULL)`,
      )
      .get(a.destination, a.destinationVersion, source.guests!);
    if (!target) conflict('Selecciona una mesa disponible con capacidad suficiente.');
    const transfer = randomUUID();
    this.db
      .prepare('INSERT INTO table_transfer VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(
        transfer,
        source.id!,
        a.id,
        a.destination,
        source.area_name!,
        source.table_name!,
        target.area!,
        target.name!,
        actor.user.id,
        now,
      );
    this.db
      .prepare('UPDATE table_visit SET table_id=?,table_name=?,area_name=? WHERE id=?')
      .run(a.destination, target.name!, target.area!, source.id!);
    this.db.prepare('UPDATE dining_table SET version=version+1 WHERE id IN (?,?)').run(a.id, a.destination);
    this.db
      .prepare('UPDATE local_order SET version=version+1,updated=? WHERE id=?')
      .run(now, source.order_id!);
    audit(
      this.db,
      actor,
      a.id,
      'move',
      { transfer, visit: source.id, orderId: source.order_id, from: a.id, to: a.destination },
      now,
    );
  }
  private serve(
    a: Exclude<FloorAction, { type: 'area' | 'table' | 'move' | 'join' }>,
    actor: Identity,
    now: string,
  ) {
    const table = this.db
      .prepare(
        `SELECT t.*,a.name areaName FROM dining_table t JOIN dining_area a ON a.id=t.area_id WHERE t.id=? AND t.active AND a.active AND NOT t.out_of_service`,
      )
      .get(a.id);
    if (!table || table.version !== a.version)
      conflict('La mesa cambió o está fuera de servicio. Actualiza el plano.');
    const visit = this.db
      .prepare('SELECT * FROM table_visit WHERE table_id=? AND closed IS NULL')
      .get(a.id);
    if (a.type === 'bill') {
      if (!visit || (visit.bill_requested && (!a.split || visit.split_requested)))
        conflict('La mesa ya cambió de estado.');
      if (actor.user.role === 'waiter' && visit.waiter_id !== actor.user.id)
        throw new AppError('FORBIDDEN', 'Esta mesa está asignada a otro mesero.');
      if (a.split) {
        if (
          !this.db
            .prepare("SELECT 1 FROM local_order WHERE id=? AND state IN ('open','pending')")
            .get(visit.order_id!)
        )
          conflict('El servicio ya está cerrado para cobro.');
        if (
          this.db.prepare('SELECT 1 FROM cash_entry WHERE order_id=?').get(visit.order_id!) ||
          this.db.prepare('SELECT 1 FROM split_plan WHERE order_id=?').get(visit.order_id!)
        )
          conflict('La cuenta ya tiene cobros o división.');
        this.db.prepare('UPDATE table_visit SET split_requested=? WHERE id=?').run(now, visit.id!);
      }
      this.db.prepare('UPDATE table_visit SET bill_requested=? WHERE id=?').run(now, visit.id!);
      audit(
        this.db,
        actor,
        a.id,
        'bill',
        { split: !!a.split, visit: visit.id, orderId: visit.order_id },
        now,
      );
    } else {
      if (actor.user.role === 'waiter' && actor.user.id !== a.waiterId)
        throw new AppError('FORBIDDEN', 'Solo puedes abrir mesas a tu nombre.');
      const waiter = this.db
        .prepare("SELECT display_name name FROM app_user WHERE id=? AND role_id='waiter' AND active")
        .get(a.waiterId);
      if (!waiter) conflict('Selecciona un mesero activo.');
      if (a.type === 'assign') {
        if (!visit) conflict('La mesa está disponible.');
        if (visit.waiter_id === a.waiterId) conflict('El mesero ya está asignado.');
        this.db
          .prepare('UPDATE local_order SET version=version+1,updated=? WHERE id=?')
          .run(now, visit.order_id!);
        this.db
          .prepare('UPDATE table_visit SET waiter_id=?,waiter_name=? WHERE id=?')
          .run(a.waiterId, waiter.name!, visit.id!);
        audit(
          this.db,
          actor,
          a.id,
          'assign',
          { visit: visit.id, orderId: visit.order_id, from: visit.waiter_id, to: a.waiterId },
          now,
        );
      } else {
        if (visit) conflict('La mesa ya está ocupada.');
        if (a.guests > Number(table.capacity)) conflict('Los comensales superan la capacidad de la mesa.');
        let orderId: string;
        if (a.folio !== null) {
          const row = this.db
            .prepare(
              "SELECT o.id,o.employee_id FROM local_order o WHERE o.folio=? AND o.state='open' AND o.cash_session_id IS NULL AND NOT EXISTS(SELECT 1 FROM table_visit v WHERE v.order_id=o.id)",
            )
            .get(a.folio);
          if (!row || (actor.user.role === 'waiter' && row.employee_id !== actor.user.id))
            conflict('El folio no está disponible para vincular.');
          orderId = String(row.id);
          this.db
            .prepare('UPDATE local_order SET version=version+1,updated=? WHERE id=?')
            .run(now, orderId);
        } else {
          orderId = randomUUID();
          this.orders.createOpen(orderId, a.waiterId, String(waiter.name), now);
        }
        const id = randomUUID();
        this.db
          .prepare(
            'INSERT INTO table_visit(id,table_id,order_id,area_name,table_name,guests,waiter_id,waiter_name,opened,opened_by) VALUES(?,?,?,?,?,?,?,?,?,?)',
          )
          .run(
            id,
            a.id,
            orderId,
            table.areaName!,
            table.name!,
            a.guests,
            a.waiterId,
            waiter.name!,
            now,
            actor.user.id,
          );
        audit(
          this.db,
          actor,
          a.id,
          'open',
          { visit: id, orderId, waiter: a.waiterId, guests: a.guests },
          now,
        );
      }
    }
    this.db.prepare('UPDATE dining_table SET version=version+1 WHERE id=?').run(a.id);
  }
}
