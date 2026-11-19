import type { Connection } from './connection';
import { randomUUID } from 'node:crypto';
import type { Restaurant, RestaurantInput } from '../../shared/contracts';
import { AppError } from '../../domain/errors';

export class RestaurantRepository {
  constructor(private readonly db: Connection) {}
  get(): Restaurant | null {
    const row = this.db.prepare(`SELECT id, name, address, phone, timezone, currency, version, updated_at AS updatedAt,
      receipt_footer AS receiptFooter, hours, tax_bps AS taxBps, tax_included AS taxIncluded, date_format AS dateFormat
      FROM restaurant WHERE singleton = 1`).get();
    return row ? { ...row, taxIncluded: Boolean(row.taxIncluded) } as unknown as Restaurant : null;
  }
  save(input: RestaurantInput, actorId: string): Restaurant {
    return this.db.transaction(() => {
      const previous = this.get();
      if ((previous?.version ?? 0) !== input.expectedVersion) {
        throw new AppError('CONFLICT', 'La configuración cambió en otra ventana. Recarga los datos antes de guardar.');
      }
      const now = new Date().toISOString();
      const id = previous?.id ?? randomUUID();
      const version = (previous?.version ?? 0) + 1;
      this.db.prepare(`INSERT INTO restaurant(singleton, id, name, address, phone, timezone, version, created_at, updated_at)
        VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(singleton) DO UPDATE SET name=excluded.name, address=excluded.address, phone=excluded.phone,
        timezone=excluded.timezone, version=excluded.version, updated_at=excluded.updated_at`)
        .run(id, input.name, input.address, input.phone, input.timezone, version, now, now);
      this.db.prepare('UPDATE restaurant SET receipt_footer=?,hours=?,tax_bps=?,tax_included=?,date_format=? WHERE singleton=1')
        .run(input.receiptFooter ?? '', input.hours ?? '', input.taxBps ?? 0, Number(input.taxIncluded ?? true), input.dateFormat ?? 'dd/MM/yyyy');
      const saved = this.get();
      if (!saved) throw new Error('No se pudo recuperar la configuración guardada.');
      const action = previous ? 'restaurant.updated' : 'restaurant.created';
      this.db.prepare(`INSERT INTO audit_log(id, actor_id, action, entity_type, entity_id, detail_json, created_at)
        VALUES (?, ?, ?, 'restaurant', ?, ?, ?)`).run(randomUUID(), actorId, action, id, JSON.stringify({ version, source: 'local' }), now);
      this.db.prepare(`INSERT INTO sync_outbox(id, aggregate_type, aggregate_id, aggregate_version, event_type, payload_json, created_at)
        VALUES (?, 'restaurant', ?, ?, ?, ?, ?)`).run(randomUUID(), id, version, action, JSON.stringify(saved), now);
      return saved;
    }).immediate();
  }
}
