import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../../domain/errors';
import type { Identity, Permission } from '../../shared/auth';
import {
  alertPreference,
  boardQuery,
  mappingQuery,
  kitchenConfig,
  type Board,
  type KitchenTicket,
  type Mapping,
  type ReadySummary,
} from '../../shared/kitchen';
import type { Orders } from './orders';
import type { Connection } from './connection';
function permit(actor: Identity, permission: Permission) {
  if (!actor.permissions.includes(permission))
    throw new AppError('FORBIDDEN', 'Tu cuenta no tiene permiso para esta operación de cocina.');
}
export class Kitchen {
  constructor(
    private db: Connection,
    private orders: Orders,
    private changed: () => void,
  ) {}
  board(input: unknown, actor: Identity): Board {
    permit(actor, 'prep.cook');
    const { station, state, page } = boardQuery.parse(input);
    const stationWhere =
      station === 'all' ? '1' : station === 'none' ? 'l.station_id IS NULL' : 'l.station_id=?';
    const stationArgs = station === 'all' || station === 'none' ? [] : [station];
    const stateWhere =
      state === 'active' ? "l.state IN ('waiting','cooking','ready')" : state === 'all' ? '1' : 'l.state=?';
    const args = [...stationArgs, ...(state === 'active' || state === 'all' ? [] : [state])];
    const match = 'l.batch_id=b.id AND ' + stationWhere + ' AND ' + stateWhere;
    return this.db
      .transaction(() => {
        const headers = this.db
          .prepare(
            `SELECT b.id,b.order_id orderId,b.seq,b.opened,b.actor_name actor,b.order_note orderNote,b.area,b.table_name tableName,
    o.folio,(v.table_name || coalesce((SELECT ' + ' || peer.area_name || ' · ' || peer.table_name FROM table_visit peer WHERE peer.joined_id=v.joined_id AND peer.id<>v.id),'')) currentTable,v.area_name currentArea,v.closed,v.waiter_name waiter,
    (SELECT coalesce(sum(quantity),0) FROM prep_line WHERE batch_id=b.id AND state IN ('ready','delivered')) finished,
    (SELECT coalesce(sum(quantity),0) FROM prep_line WHERE batch_id=b.id AND state<>'cancelled') units,
    CASE WHEN NOT EXISTS(SELECT 1 FROM prep_line WHERE batch_id=b.id AND state NOT IN ('delivered','cancelled')) THEN
    (SELECT max(e.at) FROM prep_event e JOIN prep_line x ON x.id=e.line_id WHERE x.batch_id=b.id) END ended
    FROM prep_batch b JOIN local_order o ON o.id=b.order_id LEFT JOIN table_visit v ON v.order_id=o.id
    WHERE EXISTS(SELECT 1 FROM prep_line l WHERE ${match}) ORDER BY b.rowid ${['active', 'waiting', 'cooking', 'ready'].includes(state) ? 'ASC' : 'DESC'} LIMIT 13 OFFSET ?`,
          )
          .all(...args, page * 12);
        const lines = this.db
          .prepare(`SELECT l.id,l.source,l.quantity,l.snapshot,l.note,l.state,l.version,l.request,l.station_id stationId,s.name stationName,
    coalesce((SELECT max(e.at) FROM prep_event e WHERE e.line_id=l.id AND e.kind IN ('advance','cancel')),b.opened) since
    FROM prep_line l JOIN prep_batch b ON b.id=l.batch_id LEFT JOIN kitchen_station s ON s.id=l.station_id WHERE b.id=? AND ${stationWhere} AND ${stateWhere} ORDER BY l.rowid`);
        const tickets = headers.slice(0, 12).map((h) => ({
          ...h,
          lines: lines.all(h.id!, ...args).map((l) => ({ ...l, snapshot: JSON.parse(String(l.snapshot)) })),
        })) as unknown as KitchenTicket[];
        const latest = Number(
          this.db
            .prepare(
              'SELECT coalesce(max(b.rowid),0) n FROM prep_batch b WHERE EXISTS(SELECT 1 FROM prep_line l WHERE l.batch_id=b.id AND ' +
                stationWhere +
                ')',
            )
            .get(...stationArgs)!.n,
        );
        const settings = this.db
          .prepare('SELECT warn,late,version FROM kitchen_settings')
          .get() as unknown as Pick<Board, 'warn' | 'late' | 'version'>;
        const stations = this.db
          .prepare('SELECT id,name FROM kitchen_station ORDER BY name_key')
          .all() as unknown as Board['stations'];
        const pref = this.db.prepare('SELECT sound,visual,version FROM kitchen_alerts').get()!;
        return {
          ...settings,
          alerts: { sound: !!pref.sound, visual: !!pref.visual, version: Number(pref.version) },
          stations,
          tickets,
          latest,
          more: headers.length > 12,
        };
      })
      .deferred();
  }
  summary(input: unknown, actor: Identity): ReadySummary[] {
    permit(actor, 'orders.work');
    const orderId = z.string().uuid().parse(input);
    this.orders.read(orderId, actor);
    return this.db
      .prepare(
        'SELECT l.state,sum(l.quantity) units FROM prep_line l JOIN prep_batch b ON b.id=l.batch_id WHERE b.order_id=? GROUP BY l.state',
      )
      .all(orderId) as unknown as ReadySummary[];
  }
  setAlerts(input: unknown, actor: Identity) {
    permit(actor, 'prep.cook');
    const { kind, enabled, version } = alertPreference.parse(input);
    const updated = this.db
      .transaction(() => {
        const current = this.db.prepare('SELECT * FROM kitchen_alerts').get()!;
        if (Boolean(current[kind]) === enabled) return false;
        if (current.version !== version)
          throw new AppError('CONFLICT', 'Los avisos cambiaron en otra ventana. Revisa la selección.');
        this.db
          .prepare('UPDATE kitchen_alerts SET ' + kind + '=?,version=version+1 WHERE singleton=1')
          .run(Number(enabled));
        this.db
          .prepare(
            "INSERT INTO audit_log(id,actor_id,action,entity_type,entity_id,detail_json,created_at) VALUES(?,?,'kitchen.alerts','kitchen','alerts',?,?)",
          )
          .run(randomUUID(), actor.user.id, JSON.stringify({ kind, enabled }), new Date().toISOString());
        return true;
      })
      .immediate();
    if (updated) this.changed();
  }
  mappings(input: unknown, actor: Identity): Mapping[] {
    permit(actor, 'restaurant.write');
    const { kind, search, page } = mappingQuery.parse(input);
    return this.db
      .prepare(
        `SELECT t.id,t.name,r.station FROM ${kind} t LEFT JOIN kitchen_${kind} r ON t.id=r.id WHERE instr(lower(t.name),lower(?)) ORDER BY t.name,t.id LIMIT 21 OFFSET ?`,
      )
      .all(search, page * 20) as unknown as Mapping[];
  }
  configure(input: unknown, actor: Identity) {
    permit(actor, 'restaurant.write');
    const { action, version, requestId } = kitchenConfig.parse(input);
    const digest = createHash('sha256')
      .update(JSON.stringify(['kitchen.config', version, action]))
      .digest('hex');
    const saved = this.db
      .transaction(() => {
        const previous = this.db.prepare('SELECT digest,actor FROM prep_request WHERE id=?').get(requestId);
        if (previous) {
          if (previous.digest !== digest || previous.actor !== actor.user.id)
            throw new AppError('CONFLICT', 'Solicitud en uso.');
          return false;
        }
        if (this.db.prepare('SELECT version FROM kitchen_settings').get()?.version !== version)
          throw new AppError('CONFLICT', 'La configuración cambió. Revisa los datos actuales.');
        if (action.type === 'time') {
          if (action.warn >= action.late)
            throw new AppError('VALIDATION', 'El retraso debe superar el umbral de advertencia.');
          this.db.prepare('UPDATE kitchen_settings SET warn=?,late=?').run(action.warn, action.late);
        } else if (action.type === 'station') {
          const key = action.name.normalize().toLocaleLowerCase('es-MX');
          if (
            this.db.prepare('SELECT 1 FROM kitchen_station WHERE name_key=? AND id<>?').get(key, action.id)
          )
            throw new AppError('CONFLICT', 'Ya existe una estación con ese nombre.');
          this.db
            .prepare(
              'INSERT INTO kitchen_station VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,name_key=excluded.name_key',
            )
            .run(action.id, action.name, key);
        } else {
          if (
            !this.db.prepare('SELECT 1 FROM ' + action.kind + ' WHERE id=?').get(action.id) ||
            (action.station &&
              !this.db.prepare('SELECT 1 FROM kitchen_station WHERE id=?').get(action.station))
          )
            throw new AppError('CONFLICT', 'Artículo o estación no disponible.');
          const table = 'kitchen_' + action.kind;
          if (action.station)
            this.db
              .prepare(
                'INSERT INTO ' +
                  table +
                  ' VALUES(?,?) ON CONFLICT(id) DO UPDATE SET station=excluded.station',
              )
              .run(action.id, action.station);
          else this.db.prepare('DELETE FROM ' + table + ' WHERE id=?').run(action.id);
        }
        this.db.prepare('UPDATE kitchen_settings SET version=version+1').run();
        this.db.prepare('INSERT INTO prep_request VALUES(?,?,?)').run(requestId, actor.user.id, digest);
        this.db
          .prepare(
            "INSERT INTO audit_log(id,actor_id,action,entity_type,entity_id,detail_json,created_at) VALUES(?,?,'kitchen.configure','kitchen',?,?,?)",
          )
          .run(
            randomUUID(),
            actor.user.id,
            'id' in action ? action.id : 'thresholds',
            JSON.stringify({ version, requestId, action }),
            new Date().toISOString(),
          );
        return true;
      })
      .immediate();
    if (saved) this.changed();
  }
}
