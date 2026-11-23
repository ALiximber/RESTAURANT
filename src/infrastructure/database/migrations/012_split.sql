CREATE TABLE split_plan (
 order_id TEXT PRIMARY KEY REFERENCES local_order(id), request_id TEXT UNIQUE NOT NULL, actor TEXT NOT NULL REFERENCES app_user(id),
 created TEXT NOT NULL, digest TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('items','equal'))
) STRICT;
CREATE TABLE split_part (
 id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES split_plan(order_id), number INTEGER NOT NULL CHECK(number>0),
 total INTEGER NOT NULL CHECK(total>0), allocation TEXT NOT NULL CHECK(json_valid(allocation)), UNIQUE(order_id,number)
) STRICT;
CREATE TABLE split_entry (
 entry_id TEXT PRIMARY KEY REFERENCES cash_entry(id), part_id TEXT NOT NULL REFERENCES split_part(id)
) STRICT;
CREATE INDEX split_entry_part ON split_entry(part_id);
CREATE VIEW part_balance AS
 SELECT p.id,p.order_id,p.number,p.total-coalesce((
  SELECT sum(e.amount) FROM split_entry s JOIN cash_entry e ON e.id=s.entry_id WHERE s.part_id=p.id
 ),0) balance FROM split_part p;
CREATE TRIGGER split_entry_order BEFORE INSERT ON split_entry WHEN
 (SELECT order_id FROM cash_entry WHERE id=NEW.entry_id) IS NOT (SELECT order_id FROM split_part WHERE id=NEW.part_id)
 BEGIN SELECT RAISE(ABORT,'incompatible orders'); END;
CREATE TABLE part_receipt (
 id TEXT PRIMARY KEY, part_id TEXT NOT NULL REFERENCES split_part(id), event_id TEXT NOT NULL UNIQUE REFERENCES split_entry(entry_id),
 body TEXT NOT NULL CHECK(json_valid(body)), logo TEXT REFERENCES receipt_logo(id)
) STRICT;
CREATE INDEX part_receipt_part ON part_receipt(part_id);
CREATE VIEW receipt_document AS
 SELECT id,order_id,folio,original,kind,issued,actor,employee,amount,body,logo FROM receipt
 UNION ALL
 SELECT r.id,e.order_id,o.folio,NULL,'part',e.created,e.actor,e.actor_name,p.total,r.body,r.logo
 FROM part_receipt r JOIN cash_entry e ON e.id=r.event_id JOIN split_part p ON p.id=r.part_id JOIN local_order o ON o.id=e.order_id;
ALTER TABLE print_job ADD COLUMN part_receipt_id TEXT REFERENCES part_receipt(id) CHECK(part_receipt_id IS NULL OR receipt_id IS NULL);
CREATE INDEX print_part ON print_job(part_receipt_id,created);
CREATE TRIGGER split_frozen BEFORE UPDATE OF state ON local_order WHEN OLD.state='pending' AND NEW.state='open'
 AND EXISTS(SELECT 1 FROM split_plan WHERE order_id=OLD.id)
 BEGIN SELECT RAISE(ABORT,'La división confirmada conserva sus artículos.'); END;
CREATE TRIGGER split_amounts_frozen BEFORE UPDATE OF lines,subtotal,discount,tax,total,discount_bps,included,rate ON local_order
 WHEN EXISTS(SELECT 1 FROM split_plan WHERE order_id=OLD.id) AND
 (NEW.lines<>OLD.lines OR NEW.subtotal<>OLD.subtotal OR NEW.discount<>OLD.discount OR NEW.tax<>OLD.tax OR
  NEW.total<>OLD.total OR NEW.discount_bps<>OLD.discount_bps OR NEW.included<>OLD.included OR NEW.rate<>OLD.rate)
 BEGIN SELECT RAISE(ABORT,'La división confirmada conserva sus importes.'); END;
CREATE TABLE joined_service (
 id TEXT PRIMARY KEY, actor TEXT NOT NULL REFERENCES app_user(id), created TEXT NOT NULL
) STRICT;
ALTER TABLE table_visit ADD COLUMN joined_id TEXT REFERENCES joined_service(id);
ALTER TABLE table_visit ADD COLUMN split_requested TEXT;
CREATE INDEX visit_joined ON table_visit(joined_id);
CREATE TRIGGER split_plan_update BEFORE UPDATE ON split_plan BEGIN SELECT RAISE(ABORT,'immutable split_plan'); END;
CREATE TRIGGER split_plan_delete BEFORE DELETE ON split_plan BEGIN SELECT RAISE(ABORT,'immutable split_plan'); END;
CREATE TRIGGER split_part_update BEFORE UPDATE ON split_part BEGIN SELECT RAISE(ABORT,'immutable split_part'); END;
CREATE TRIGGER split_part_delete BEFORE DELETE ON split_part BEGIN SELECT RAISE(ABORT,'immutable split_part'); END;
CREATE TRIGGER split_entry_update BEFORE UPDATE ON split_entry BEGIN SELECT RAISE(ABORT,'immutable split_entry'); END;
CREATE TRIGGER split_entry_delete BEFORE DELETE ON split_entry BEGIN SELECT RAISE(ABORT,'immutable split_entry'); END;
CREATE TRIGGER part_receipt_update BEFORE UPDATE ON part_receipt BEGIN SELECT RAISE(ABORT,'immutable part_receipt'); END;
CREATE TRIGGER part_receipt_delete BEFORE DELETE ON part_receipt BEGIN SELECT RAISE(ABORT,'immutable part_receipt'); END;
CREATE TRIGGER joined_service_update BEFORE UPDATE ON joined_service BEGIN SELECT RAISE(ABORT,'immutable joined_service'); END;
CREATE TRIGGER joined_service_delete BEFORE DELETE ON joined_service BEGIN SELECT RAISE(ABORT,'immutable joined_service'); END;
