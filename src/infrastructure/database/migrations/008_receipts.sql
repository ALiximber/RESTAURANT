CREATE TABLE receipt_logo (id TEXT PRIMARY KEY, image TEXT NOT NULL) STRICT;
CREATE TABLE receipt_settings (singleton INTEGER PRIMARY KEY CHECK(singleton=1), paper INTEGER NOT NULL CHECK(paper IN(58,80)), printer TEXT NOT NULL, automatic INTEGER NOT NULL CHECK(automatic IN(0,1)), logo TEXT REFERENCES receipt_logo(id), version INTEGER NOT NULL) STRICT;
INSERT INTO receipt_settings VALUES(1,80,'',0,NULL,0);
CREATE TABLE receipt (
 id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES local_order(id), folio INTEGER NOT NULL,
 event_id TEXT NOT NULL UNIQUE REFERENCES cash_entry(id), original TEXT REFERENCES receipt(id),
 kind TEXT NOT NULL CHECK(kind IN ('sale','refund','void','settlement')),
 issued TEXT NOT NULL, actor TEXT NOT NULL REFERENCES app_user(id), employee TEXT NOT NULL,
 amount INTEGER NOT NULL, recognized INTEGER NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),logo TEXT REFERENCES receipt_logo(id)
) STRICT;
CREATE UNIQUE INDEX receipt_original ON receipt(order_id) WHERE kind='sale';
CREATE INDEX receipt_date ON receipt(issued DESC,id);
CREATE INDEX receipt_employee ON receipt(actor,issued DESC);
CREATE INDEX receipt_folio ON receipt(folio,issued DESC);
CREATE INDEX receipt_correction ON receipt(original,kind);
CREATE INDEX receipt_legacy_audit ON audit_log(entity_id,created_at);
CREATE INDEX receipt_legacy_request ON audit_log(json_extract(detail_json,'$.requestId')) WHERE entity_type='cash_session';
CREATE INDEX receipt_order ON receipt(order_id,kind);
CREATE TABLE receipt_payment(receipt_id TEXT NOT NULL REFERENCES receipt(id),entry_id TEXT PRIMARY KEY REFERENCES cash_entry(id),method TEXT NOT NULL) STRICT;
CREATE INDEX receipt_method ON receipt_payment(method,receipt_id);
CREATE INDEX cash_entry_date ON cash_entry(created,bucket);
CREATE TRIGGER receipt_no_update BEFORE UPDATE ON receipt BEGIN SELECT RAISE(ABORT,'immutable receipt'); END;
CREATE TRIGGER receipt_no_delete BEFORE DELETE ON receipt BEGIN SELECT RAISE(ABORT,'immutable receipt'); END;
CREATE TABLE print_job (
 id TEXT PRIMARY KEY,receipt_id TEXT REFERENCES receipt(id), previous TEXT UNIQUE REFERENCES print_job(id),
 actor TEXT NOT NULL REFERENCES app_user(id),employee TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL,
 printer TEXT NOT NULL,paper INTEGER NOT NULL CHECK(paper IN(58,80)),copies INTEGER NOT NULL CHECK(copies BETWEEN 1 AND 3),
 copy INTEGER NOT NULL CHECK(copy IN(0,1)),attempt INTEGER NOT NULL,status TEXT NOT NULL CHECK(status IN('pending','sending','sent','error','unknown')),error TEXT NOT NULL,digest TEXT NOT NULL
) STRICT;
CREATE INDEX print_pending ON print_job(status,created);
CREATE INDEX print_receipt ON print_job(receipt_id,created);
