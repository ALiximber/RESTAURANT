import { randomUUID } from 'node:crypto';
import { AppError } from '../../domain/errors';
import {
  categorySchema,
  productSchema,
  filterSchema,
  pageSize,
  type Category,
  type Product,
  type CatalogPage,
} from '../../shared/catalog';
import type { Connection } from './connection';

export class CatalogRepository {
  constructor(private readonly db: Connection) {}
  list(input: unknown, pos = false): CatalogPage {
    const { search, category, status, page, favorites } = filterSchema.parse(input);
    const categories = this.db
      .prepare(
        'SELECT id,name,icon,position,active,version FROM category ORDER BY position,name COLLATE NOCASE,id',
      )
      .all()
      .map((row) => ({ ...row, active: Boolean(row.active) }) as Category);
    const where = `FROM product p JOIN category c ON c.id=p.category_id
      WHERE (?=0 OR (c.active=1 AND p.active=1)) AND (? IS NULL OR p.id IN(SELECT value FROM json_each(?))) AND (?='' OR p.category_id=?) AND (instr(lower(p.name),lower(?)) OR instr(lower(p.sku),lower(?)))
      AND (?='all' OR (?='active' AND p.active=1) OR (?='inactive' AND p.active=0)
      OR (?='available' AND p.active=1 AND p.available=1 AND c.active=1))`;
    const ids = favorites ? JSON.stringify(favorites) : null;
    const args = [+pos, ids, ids, category, category, search, search, status, status, status, status];
    const total = Number(this.db.prepare('SELECT count(*) AS n ' + where).get(...args)?.n);
    const products = this.db
      .prepare(
        'SELECT p.id,p.name,p.description,p.category_id AS categoryId,p.sku,p.price,p.tax_rate AS taxRate,p.image,p.active,p.available,p.variants,p.extras,p.version ' +
          where +
          ' ORDER BY p.name COLLATE NOCASE,p.id LIMIT ? OFFSET ?',
      )
      .all(...args, pageSize, page * pageSize)
      .map(
        (row) =>
          ({
            ...row,
            active: Boolean(row.active),
            available: Boolean(row.available),
            variants: JSON.parse(String(row.variants)),
            extras: JSON.parse(String(row.extras)),
          }) as Product,
      );
    return { categories:pos?categories.filter(c=>c.active):categories, products, total };
  }
  saveCategory(input: unknown, actor: string) {
    const item = categorySchema.parse(input);
    this.save('category', item, actor, () => {
      if (this.db.prepare('SELECT id FROM category WHERE name=? AND id<>?').get(item.name, item.id))
        throw new AppError('CONFLICT', 'Ya existe esa categoría.');
      this.db
        .prepare(
          `INSERT INTO category(id,name,icon,position,active,version,updated_by) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name,icon=excluded.icon,position=excluded.position,active=excluded.active,version=excluded.version,updated_by=excluded.updated_by`,
        )
        .run(item.id, item.name, item.icon, item.position, +item.active, item.version + 1, actor);
    });
  }
  saveProduct(input: unknown, actor: string) {
    const item = productSchema.parse(input);
    this.save('product', item, actor, (now) => {
      if (!this.db.prepare('SELECT id FROM category WHERE id=?').get(item.categoryId))
        throw new AppError('VALIDATION', 'Selecciona una categoría existente.');
      if (this.db.prepare('SELECT id FROM product WHERE sku=? AND id<>?').get(item.sku, item.id))
        throw new AppError('CONFLICT', 'El SKU ya está en uso.');
      this.db
        .prepare(
          `INSERT INTO product(id,category_id,name,description,sku,price,image,active,available,variants,extras,created_at,updated_at,updated_by,version,tax_rate)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET category_id=excluded.category_id,name=excluded.name,
        description=excluded.description,sku=excluded.sku,price=excluded.price,image=excluded.image,active=excluded.active,available=excluded.available,
        variants=excluded.variants,extras=excluded.extras,tax_rate=excluded.tax_rate,updated_at=excluded.updated_at,updated_by=excluded.updated_by,version=excluded.version`,
        )
        .run(
          item.id,
          item.categoryId,
          item.name,
          item.description,
          item.sku,
          item.price,
          item.image,
          +item.active,
          +item.available,
          JSON.stringify(item.variants),
          JSON.stringify(item.extras),
          now,
          now,
          actor,
          item.version + 1,
          item.taxRate ?? null,
        );
    });
  }
  private save(
    table: 'category' | 'product',
    item: Product | Category,
    actor: string,
    write: (now: string) => void,
  ) {
    this.db
      .transaction(() => {
        const previous = this.db.prepare('SELECT version FROM ' + table + ' WHERE id=?').get(item.id);
        if ((previous?.version ?? 0) !== item.version)
          throw new AppError('CONFLICT', 'El registro cambió. Actualiza el catálogo.');
        const now = new Date().toISOString();
        write(now);
        const action = table + (previous ? '.updated' : '.created');
        this.db
          .prepare(
            'INSERT INTO audit_log(id,actor_id,action,entity_type,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?,?)',
          )
          .run(
            randomUUID(),
            actor,
            action,
            table,
            item.id,
            JSON.stringify({ name: item.name, active: item.active, version: item.version + 1 }),
            now,
          );
        this.db
          .prepare(
            'INSERT INTO sync_outbox(id,aggregate_type,aggregate_id,aggregate_version,event_type,payload_json,created_at) VALUES(?,?,?,?,?,?,?)',
          )
          .run(
            randomUUID(),
            table,
            item.id,
            item.version + 1,
            action,
            JSON.stringify({ ...item, version: item.version + 1 }),
            now,
          );
      })
      .immediate();
  }
}
