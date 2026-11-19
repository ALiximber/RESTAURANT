ALTER TABLE app_user ADD COLUMN recovery_digest TEXT;
ALTER TABLE audit_log ADD COLUMN actor_name TEXT;
-- Historical names cannot be inferred from current accounts.
CREATE TRIGGER audit_actor_snapshot AFTER INSERT ON audit_log WHEN NEW.actor_id IS NOT NULL
BEGIN
  UPDATE audit_log SET actor_name = (SELECT display_name FROM app_user WHERE id=NEW.actor_id) WHERE id=NEW.id;
END;
CREATE INDEX audit_page_idx ON audit_log(created_at DESC,id DESC);
-- Discard the legacy global counter that included successful logins.
DELETE FROM auth_throttle WHERE key='global';
