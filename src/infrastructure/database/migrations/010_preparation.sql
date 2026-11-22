INSERT INTO permission VALUES ('prep.read'),('prep.send'),('prep.cook'),('prep.serve'),('prep.manage');
INSERT INTO role_permission SELECT id,'prep.read' FROM role WHERE id IN ('owner','manager','waiter','cook');
INSERT INTO role_permission SELECT id,'prep.send' FROM role WHERE id IN ('owner','manager','waiter');
INSERT INTO role_permission SELECT id,'prep.serve' FROM role WHERE id IN ('owner','manager','waiter');
INSERT INTO role_permission SELECT id,'prep.cook' FROM role WHERE id IN ('owner','manager','cook');
INSERT INTO role_permission SELECT id,'prep.manage' FROM role WHERE id IN ('owner','manager');
CREATE TABLE prep_batch(
 id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES local_order(id),seq INTEGER NOT NULL CHECK(seq>0),
 order_version INTEGER NOT NULL,opened TEXT NOT NULL,actor TEXT NOT NULL REFERENCES app_user(id),actor_name TEXT NOT NULL,
 area TEXT,table_name TEXT,order_note TEXT NOT NULL, UNIQUE(order_id,seq),UNIQUE(order_id,order_version)
) STRICT;
CREATE TABLE prep_line(
 id TEXT PRIMARY KEY,batch_id TEXT NOT NULL REFERENCES prep_batch(id),source TEXT NOT NULL,quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 999),
 snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),note TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'waiting' CHECK(state IN ('waiting','cooking','ready','delivered','cancelled')),
 version INTEGER NOT NULL DEFAULT 1,request TEXT NOT NULL DEFAULT '',deducted INTEGER NOT NULL DEFAULT 0 CHECK(deducted IN(0,1) AND (deducted=0 OR state='cancelled')),UNIQUE(batch_id,source)
) STRICT;
CREATE INDEX prep_line_source ON prep_line(source);
CREATE INDEX prep_line_state ON prep_line(state,batch_id);
CREATE TABLE prep_event(id TEXT PRIMARY KEY,line_id TEXT NOT NULL REFERENCES prep_line(id),at TEXT NOT NULL,actor TEXT NOT NULL REFERENCES app_user(id),
 actor_name TEXT NOT NULL,kind TEXT NOT NULL,detail TEXT NOT NULL CHECK(json_valid(detail))) STRICT;
CREATE INDEX prep_event_line ON prep_event(line_id,at);
CREATE TABLE prep_request(id TEXT PRIMARY KEY,actor TEXT NOT NULL REFERENCES app_user(id),digest TEXT NOT NULL) STRICT;
CREATE TRIGGER prep_event_update BEFORE UPDATE ON prep_event BEGIN SELECT RAISE(ABORT,'immutable preparation event'); END;
CREATE TRIGGER prep_event_delete BEFORE DELETE ON prep_event BEGIN SELECT RAISE(ABORT,'immutable preparation event'); END;
CREATE TRIGGER prep_snapshot BEFORE UPDATE OF id,batch_id,source,quantity,snapshot ON prep_line BEGIN SELECT RAISE(ABORT,'immutable preparation item'); END;
CREATE TRIGGER prep_batch_update BEFORE UPDATE ON prep_batch BEGIN SELECT RAISE(ABORT,'immutable preparation batch'); END;
CREATE TRIGGER prep_batch_delete BEFORE DELETE ON prep_batch BEGIN SELECT RAISE(ABORT,'immutable preparation batch'); END;
CREATE TRIGGER prep_line_delete BEFORE DELETE ON prep_line BEGIN SELECT RAISE(ABORT,'immutable preparation item'); END;

