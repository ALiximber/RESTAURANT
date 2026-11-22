INSERT INTO permission VALUES ('floor.read'),('floor.serve'),('floor.manage');
INSERT INTO role_permission SELECT id,'floor.read' FROM role WHERE id IN ('owner','manager','waiter','cashier');
INSERT INTO role_permission SELECT id,'floor.serve' FROM role WHERE id IN ('owner','manager','waiter');
INSERT INTO role_permission SELECT id,'floor.manage' FROM role WHERE id IN ('owner','manager');

CREATE TABLE dining_area (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE,
 description TEXT NOT NULL, position INTEGER NOT NULL CHECK(position>=0),
 active INTEGER NOT NULL CHECK(active IN (0,1)), version INTEGER NOT NULL CHECK(version>0)
) STRICT;
CREATE TABLE dining_table (
 id TEXT PRIMARY KEY, area_id TEXT NOT NULL REFERENCES dining_area(id),
 name TEXT NOT NULL, name_key TEXT NOT NULL, capacity INTEGER NOT NULL CHECK(capacity BETWEEN 1 AND 100),
 position INTEGER NOT NULL CHECK(position>=0), active INTEGER NOT NULL CHECK(active IN (0,1)),
 out_of_service INTEGER NOT NULL CHECK(out_of_service IN (0,1)), version INTEGER NOT NULL CHECK(version>0),
 UNIQUE(area_id,name_key)
) STRICT;
CREATE INDEX dining_table_plan ON dining_table(area_id,position);
CREATE TABLE table_visit (
 id TEXT PRIMARY KEY, table_id TEXT NOT NULL REFERENCES dining_table(id), order_id TEXT NOT NULL UNIQUE REFERENCES local_order(id),
 area_name TEXT NOT NULL, table_name TEXT NOT NULL, guests INTEGER NOT NULL CHECK(guests BETWEEN 1 AND 100),
 waiter_id TEXT NOT NULL REFERENCES app_user(id), waiter_name TEXT NOT NULL, opened TEXT NOT NULL, opened_by TEXT NOT NULL REFERENCES app_user(id),
 bill_requested TEXT, closed TEXT, outcome TEXT CHECK(outcome IN ('paid','cancelled')), CHECK((closed IS NULL)=(outcome IS NULL))
) STRICT;
CREATE UNIQUE INDEX table_one_party ON table_visit(table_id) WHERE closed IS NULL;
CREATE INDEX table_waiter_visits ON table_visit(waiter_id,closed);
CREATE TABLE table_transfer(
 id TEXT PRIMARY KEY, visit_id TEXT NOT NULL REFERENCES table_visit(id),
 from_table TEXT NOT NULL REFERENCES dining_table(id),to_table TEXT NOT NULL REFERENCES dining_table(id),
 from_area_name TEXT NOT NULL,from_table_name TEXT NOT NULL,to_area_name TEXT NOT NULL,to_table_name TEXT NOT NULL,
 actor TEXT NOT NULL REFERENCES app_user(id),moved TEXT NOT NULL,CHECK(from_table<>to_table)
) STRICT;
CREATE INDEX transfer_history ON table_transfer(visit_id,moved);
CREATE TRIGGER transfer_keep BEFORE DELETE ON table_transfer BEGIN SELECT RAISE(ABORT,'historical transfer'); END;
CREATE TRIGGER transfer_freeze BEFORE UPDATE ON table_transfer BEGIN SELECT RAISE(ABORT,'historical transfer'); END;
CREATE TABLE floor_request(id TEXT PRIMARY KEY, actor TEXT NOT NULL REFERENCES app_user(id), digest TEXT NOT NULL) STRICT;
CREATE TRIGGER table_visit_closed BEFORE UPDATE ON table_visit WHEN OLD.closed IS NOT NULL
 BEGIN SELECT RAISE(ABORT,'closed table visit'); END;
CREATE TRIGGER table_visit_keep BEFORE DELETE ON table_visit BEGIN SELECT RAISE(ABORT,'historical table visit'); END;
