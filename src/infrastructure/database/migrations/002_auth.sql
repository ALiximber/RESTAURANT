CREATE TABLE role (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE) STRICT;
CREATE TABLE permission (id TEXT PRIMARY KEY) STRICT;
CREATE TABLE role_permission (
  role_id TEXT NOT NULL REFERENCES role(id), permission_id TEXT NOT NULL REFERENCES permission(id),
  PRIMARY KEY (role_id, permission_id)
) STRICT;
INSERT INTO role VALUES ('owner','Propietario'),('manager','Gerente'),('cashier','Cajero'),('waiter','Mesero'),('cook','Cocinero');
INSERT INTO permission VALUES ('workspace.read'),('restaurant.write'),('users.read'),('users.manage'),('system.read'),('audit.read');
INSERT INTO role_permission SELECT 'owner', id FROM permission;
INSERT INTO role_permission SELECT 'manager', id FROM permission WHERE id != 'restaurant.write';
INSERT INTO role_permission VALUES ('cashier','workspace.read'),('waiter','workspace.read'),('cook','workspace.read');

CREATE TABLE app_user (
  id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK(length(username) BETWEEN 3 AND 40),
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 2 AND 80),
  password_hash TEXT NOT NULL, role_id TEXT NOT NULL REFERENCES role(id),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  must_change_password INTEGER NOT NULL DEFAULT 1 CHECK(must_change_password IN (0,1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX app_user_role_idx ON app_user(role_id, active);
CREATE TRIGGER preserve_last_owner_update BEFORE UPDATE OF active,role_id ON app_user
WHEN OLD.role_id='owner' AND OLD.active=1 AND (NEW.role_id!='owner' OR NEW.active=0)
AND (SELECT COUNT(*) FROM app_user WHERE role_id='owner' AND active=1)=1
BEGIN SELECT RAISE(ABORT,'last_active_owner'); END;
CREATE TRIGGER preserve_last_owner_delete BEFORE DELETE ON app_user
WHEN OLD.role_id='owner' AND OLD.active=1 AND (SELECT COUNT(*) FROM app_user WHERE role_id='owner' AND active=1)=1
BEGIN SELECT RAISE(ABORT,'last_active_owner'); END;

CREATE TABLE auth_throttle (
  key TEXT PRIMARY KEY, attempts INTEGER NOT NULL CHECK(attempts >= 0), window_start INTEGER NOT NULL
) STRICT;

ALTER TABLE restaurant ADD COLUMN receipt_footer TEXT NOT NULL DEFAULT '' CHECK(length(receipt_footer) <= 200);
ALTER TABLE restaurant ADD COLUMN hours TEXT NOT NULL DEFAULT '' CHECK(length(hours) <= 400);
ALTER TABLE restaurant ADD COLUMN tax_bps INTEGER NOT NULL DEFAULT 0 CHECK(tax_bps BETWEEN 0 AND 10000);
ALTER TABLE restaurant ADD COLUMN tax_included INTEGER NOT NULL DEFAULT 1 CHECK(tax_included IN (0,1));
ALTER TABLE restaurant ADD COLUMN date_format TEXT NOT NULL DEFAULT 'dd/MM/yyyy' CHECK(date_format IN ('dd/MM/yyyy','yyyy-MM-dd'));
