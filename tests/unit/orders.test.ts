import { afterEach, beforeEach, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { loadMigrations, openDatabase } from '../../src/infrastructure/database/database';
import type { Connection } from '../../src/infrastructure/database/connection';
import { FoundationService } from '../../src/application/foundation-service';
import { OperationGate } from '../../src/application/operation-gate';
import { orderTotals } from '../../src/domain/order-totals';
import type { Action, Command, Order } from '../../src/shared/orders';
import type { Identity } from '../../src/shared/auth';

let db: Connection, service: FoundationService, owner: Identity;
const categoryId = randomUUID(),
  productId = randomUUID();
const product = {
  id: productId,
  version: 0,
  categoryId,
  sku: 'TACO',
  name: 'Taco',
  price: 1000,
  description: '',
  image: null,
  active: true,
  available: true,
  variants: [{ name: 'Grande', cents: 1500 }],
  extras: [{ name: 'Queso', cents: 200 }],
};
const add: Action = { type: 'add', productId, productVersion: 1, variant: 'Grande', extras: ['Queso'] };
function command(action: Action, order?: Order): Command {
  return { id: order?.id ?? randomUUID(), requestId: randomUUID(), version: order?.version ?? 0, action };
}
beforeEach(() => {
  db = openDatabase(':memory:', loadMigrations(resolve('src/infrastructure/database/migrations')));
  service = new FoundationService(db, 'test', 'alpha');
  const id = randomUUID();
  db.prepare(
    "INSERT INTO app_user(id,username,display_name,password_hash,role_id,created_at,updated_at) VALUES(?,'owner','Propietaria','fixture','owner','now','now')",
  ).run(id);
  owner = {
    user: {
      id,
      displayName: 'Propietaria',
      username: 'owner',
      active: true,
      role: 'owner',
      version: 1,
      mustChangePassword: false,
    },
    permissions: ['orders.work', 'orders.supervise'],
    expiresAt: '',
  };
  service.saveRestaurant(
    {
      name: 'Prueba',
      address: '',
      phone: '',
      timezone: 'America/Mexico_City',
      expectedVersion: 0,
      taxBps: 1600,
      taxIncluded: false,
    },
    id,
  );
  service.catalog.saveCategory(
    { id: categoryId, version: 0, name: 'Comida', icon: '🌮', position: 1, active: true },
    id,
  );
  service.catalog.saveProduct(product, id);
});
afterEach(() => db.close());
it('conserva snapshots, redondea por línea y admite tasas mixtas', () => {
  const cmd = command(add);
  let order = service.orders.execute(cmd, owner);
  expect(order).toMatchObject({ version: 1, state: 'open', subtotal: 1700, tax: 272, total: 1972 });
  expect(order.lines[0]).toMatchObject({
    base: 1000,
    unit: 1700,
    rate: 1600,
    variant: { name: 'Grande', cents: 1500 },
    extras: product.extras,
  });
  service.catalog.saveProduct(
    { ...product, version: 1, name: 'Cambiado', price: 333, taxRate: 0 },
    owner.user.id,
  );
  order = service.orders.execute(
    command({ ...add, productVersion: 2, variant: null, extras: [] }, order),
    owner,
  );
  expect(order.lines.map((l) => l.name)).toEqual(['Taco', 'Cambiado']);
  order = service.orders.execute(command({ type: 'discount', bps: 1000 }, order), owner);
  expect(order).toMatchObject({ subtotal: 2033, discount: 203, tax: 245, total: 2075 });
  const line = { ...order.lines[0]!, unit: 1160 };
  expect(orderTotals([line], true, 1000)).toEqual({ subtotal: 1000, discount: 100, tax: 144, total: 1044 });
  expect(orderTotals([{ ...line, unit: 5, rate: 1000 }], false, 0).tax).toBe(1);
});
it('aplica una solicitud una sola vez y rechaza escrituras obsoletas o importes externos', () => {
  const cmd = command(add);
  const order = service.orders.execute(cmd, owner);
  expect(service.orders.execute(cmd, owner)).toEqual(order);
  expect(() => service.orders.execute({ ...cmd, action: { type: 'note', note: 'otro' } }, owner)).toThrow();
  const edit = command({ type: 'line', lineId: order.lines[0]!.id, quantity: 2, note: 'Sin sal' }, order);
  expect(service.orders.execute(edit, owner)).toMatchObject({ total: 3944 });
  expect(() => service.orders.execute({ ...edit, requestId: randomUUID() }, owner)).toThrow('cambió');
  expect(() => service.orders.execute({ ...cmd, total: 0 }, owner)).toThrow();
  expect(service.orders.history({ page: 0 }, owner)).toHaveLength(1);
});
it('protege estados, descuentos, cancelación, propiedad y reinicio', () => {
  const gate = new OperationGate(() => service.orders.maintenanceBlocker());
  let order = service.orders.execute(command(add), owner);
  expect(() => gate.enterMaintenance()).toThrow();
  const cashier: Identity = {
    ...owner,
    permissions: ['orders.work'],
    user: { ...owner.user, role: 'cashier' },
  };
  const waiter: Identity = { ...cashier, user: { ...cashier.user, id: randomUUID(), role: 'waiter' } };
  expect(service.orders.history({ page: 0 }, waiter)).toEqual([]);
  expect(() => service.orders.read(order.id, waiter)).toThrow();
  expect(() => service.orders.execute(command({ type: 'discount', bps: 100 }, order), cashier)).toThrow();
  expect(() =>
    service.orders.execute(command({ type: 'state', state: 'cancelled' }, order), cashier),
  ).toThrow();
  order = service.orders.execute(command({ type: 'state', state: 'suspended' }, order), cashier);
  gate.enterMaintenance()();
  expect(() => service.orders.execute(command(add, order), owner)).toThrow();
  order = service.orders.execute(command({ type: 'state', state: 'open' }, order), owner);
  order = service.orders.execute(command({ type: 'remove', lineId: order.lines[0]!.id }, order), cashier);
  expect(() => service.orders.execute(command({ type: 'state', state: 'pending' }, order), owner)).toThrow();
  order = service.orders.execute(command(add, order), cashier);
  order = service.orders.execute(command({ type: 'state', state: 'pending' }, order), cashier);
  expect(() => gate.enterMaintenance()).toThrow();
  order = service.orders.execute(command({ type: 'state', state: 'cancelled' }, order), owner);
  expect(() => service.orders.execute(command(add, order), owner)).toThrow();
  expect(db.prepare("SELECT actor_id FROM audit_log WHERE action='order.cancelled'").get()?.actor_id).toBe(
    owner.user.id,
  );
  gate.enterMaintenance()();
});
it('revierte la creación si falla auditoría o el producto ya no se vende', () => {
  service.catalog.saveProduct({ ...product, available: false, version: 1 }, owner.user.id);
  expect(() => service.orders.execute(command({ ...add, productVersion: 2 }), owner)).toThrow();
  expect(service.orders.history({ page: 0 }, owner)).toEqual([]);
  service.catalog.saveProduct({ ...product, version: 2 }, owner.user.id);
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT,'test rollback'); END;");
  expect(() => service.orders.execute(command({ ...add, productVersion: 3 }), owner)).toThrow();
  expect(service.orders.history({ page: 0 }, owner)).toEqual([]);
  expect(db.prepare('SELECT count(*) n FROM order_request').get()?.n).toBe(0);
});
