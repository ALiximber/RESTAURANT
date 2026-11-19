ALTER TABLE product ADD COLUMN tax_rate INTEGER CHECK(tax_rate BETWEEN 0 AND 10000);
INSERT INTO permission VALUES ('orders.work'),('orders.supervise');
INSERT INTO role_permission SELECT id,'orders.work' FROM role WHERE id IN ('owner','manager','cashier','waiter');
INSERT INTO role_permission VALUES ('owner','orders.supervise'),('manager','orders.supervise');
CREATE TABLE local_order (
 folio INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, employee_id TEXT NOT NULL REFERENCES app_user(id),
 employee TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL, version INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('open','suspended','pending','cancelled')),
 note TEXT NOT NULL, lines TEXT NOT NULL CHECK(json_valid(lines)), rate INTEGER NOT NULL, included INTEGER NOT NULL CHECK(included IN(0,1)),
 discount_bps INTEGER NOT NULL, subtotal INTEGER NOT NULL, discount INTEGER NOT NULL, tax INTEGER NOT NULL,total INTEGER NOT NULL
) STRICT;
CREATE INDEX local_order_state ON local_order(state,folio);
CREATE INDEX local_order_employee ON local_order(employee_id,folio);
CREATE TABLE order_request (id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES local_order(id), actor TEXT NOT NULL REFERENCES app_user(id), digest TEXT NOT NULL) STRICT;
