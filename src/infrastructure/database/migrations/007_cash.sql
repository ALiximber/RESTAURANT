INSERT INTO permission VALUES ('cash.work'),('cash.supervise');
INSERT INTO role_permission SELECT id,'cash.work' FROM role WHERE id IN ('owner','manager','cashier');
INSERT INTO role_permission VALUES ('owner','cash.supervise'),('manager','cash.supervise');
CREATE TABLE cash_terminal(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE) STRICT;
INSERT INTO cash_terminal VALUES ('7e8cd678-73a8-4b08-8617-aa4400000001','Caja principal'),('7e8cd678-73a8-4b08-8617-aa4400000002','Caja auxiliar');
CREATE TABLE cash_session(
 id TEXT PRIMARY KEY, terminal_id TEXT NOT NULL REFERENCES cash_terminal(id),
 employee_id TEXT NOT NULL REFERENCES app_user(id), employee_name TEXT NOT NULL, opened TEXT NOT NULL, opening INTEGER NOT NULL CHECK(opening>=0),
 closed TEXT, version INTEGER NOT NULL DEFAULT 1 CHECK(version>=1)
) STRICT;
CREATE UNIQUE INDEX cash_one_open ON cash_session(terminal_id) WHERE closed IS NULL;
CREATE INDEX cash_sessions_by_owner ON cash_session(employee_id,opened);
-- Expand the state constraint while preserving folios and completed order request IDs.
ALTER TABLE order_request RENAME TO previous_order_request;
ALTER TABLE local_order RENAME TO previous_order;
CREATE TABLE local_order (
 folio INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, employee_id TEXT NOT NULL REFERENCES app_user(id),
 employee TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL, version INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('open','suspended','pending','cancelled','paid')),
 note TEXT NOT NULL, lines TEXT NOT NULL CHECK(json_valid(lines)), rate INTEGER NOT NULL, included INTEGER NOT NULL CHECK(included IN(0,1)),
 discount_bps INTEGER NOT NULL, subtotal INTEGER NOT NULL, discount INTEGER NOT NULL, tax INTEGER NOT NULL,total INTEGER NOT NULL,
 cash_session_id TEXT REFERENCES cash_session(id)
) STRICT;
INSERT INTO local_order SELECT previous_order.*,NULL FROM previous_order;
CREATE TABLE order_request (id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES local_order(id), actor TEXT NOT NULL REFERENCES app_user(id), digest TEXT NOT NULL) STRICT;
INSERT INTO order_request SELECT * FROM previous_order_request;
DROP TABLE previous_order_request;
DROP TABLE previous_order;
CREATE INDEX local_order_state ON local_order(state,folio);
CREATE INDEX local_order_employee ON local_order(employee_id,folio);
CREATE INDEX local_order_cash ON local_order(cash_session_id,state);

CREATE TABLE cash_request(id TEXT PRIMARY KEY,actor TEXT NOT NULL REFERENCES app_user(id),digest TEXT NOT NULL,session_id TEXT NOT NULL REFERENCES cash_session(id)) STRICT;
-- Payments and drawer movements share one immutable journal. Signed amounts are net retained.
CREATE TABLE cash_entry(
 id TEXT PRIMARY KEY REFERENCES cash_request(id), session_id TEXT NOT NULL REFERENCES cash_session(id),
 order_id TEXT REFERENCES local_order(id), original TEXT UNIQUE REFERENCES cash_entry(id),
 kind TEXT NOT NULL CHECK(kind IN ('payment','income','withdrawal','void','refund')),
 bucket TEXT NOT NULL CHECK(bucket IN ('cash','card','transfer','income','withdrawal')),
 amount INTEGER NOT NULL, received INTEGER, change_due INTEGER, reference TEXT NOT NULL,
 reason TEXT NOT NULL,actor TEXT NOT NULL REFERENCES app_user(id),actor_name TEXT NOT NULL,created TEXT NOT NULL,
 CHECK((kind IN ('void','refund'))=(original IS NOT NULL)),
 CHECK((bucket IN ('cash','card','transfer'))=(order_id IS NOT NULL)),
 CHECK(kind!='payment' OR (order_id IS NOT NULL AND amount>=0)),
 CHECK(kind!='income' OR (bucket='income' AND amount>0)),
 CHECK(kind!='withdrawal' OR (bucket='withdrawal' AND amount<0)),
 CHECK((kind='payment' AND bucket='cash' AND received IS NOT NULL AND change_due IS NOT NULL AND received>=amount AND change_due=received-amount)
    OR ((kind!='payment' OR bucket!='cash') AND received IS NULL AND change_due IS NULL))
) STRICT;
CREATE INDEX cash_entry_order ON cash_entry(order_id);
CREATE INDEX cash_entry_session ON cash_entry(session_id,created);
CREATE TABLE cash_close(id TEXT PRIMARY KEY REFERENCES cash_request(id),session_id TEXT NOT NULL UNIQUE REFERENCES cash_session(id),
 actor TEXT NOT NULL REFERENCES app_user(id), actor_name TEXT NOT NULL, created TEXT NOT NULL, summary TEXT NOT NULL CHECK(json_valid(summary)),
 counted INTEGER NOT NULL CHECK(counted>=0), difference INTEGER NOT NULL) STRICT;
CREATE TRIGGER cash_session_closed BEFORE UPDATE ON cash_session WHEN OLD.closed IS NOT NULL
 BEGIN SELECT RAISE(ABORT,'immutable closed session'); END;
CREATE TRIGGER cash_order_amounts BEFORE UPDATE OF lines,subtotal,total,tax,discount,discount_bps,included,rate ON local_order WHEN OLD.cash_session_id IS NOT NULL
 BEGIN SELECT RAISE(ABORT,'locked paid items'); END;
CREATE TRIGGER cash_entry_open BEFORE INSERT ON cash_entry WHEN (SELECT closed FROM cash_session WHERE id=NEW.session_id) IS NOT NULL
 BEGIN SELECT RAISE(ABORT,'closed session'); END;
CREATE TRIGGER cash_entry_no_update BEFORE UPDATE ON cash_entry BEGIN SELECT RAISE(ABORT,'immutable financial record'); END;
CREATE TRIGGER cash_entry_no_delete BEFORE DELETE ON cash_entry BEGIN SELECT RAISE(ABORT,'immutable financial record'); END;
CREATE TRIGGER cash_close_no_update BEFORE UPDATE ON cash_close BEGIN SELECT RAISE(ABORT,'immutable financial record'); END;
CREATE TRIGGER cash_close_no_delete BEFORE DELETE ON cash_close BEGIN SELECT RAISE(ABORT,'immutable financial record'); END;
CREATE TRIGGER cash_request_no_update BEFORE UPDATE ON cash_request BEGIN SELECT RAISE(ABORT,'immutable financial record'); END;
CREATE TRIGGER cash_request_no_delete BEFORE DELETE ON cash_request BEGIN SELECT RAISE(ABORT,'immutable financial record'); END;
