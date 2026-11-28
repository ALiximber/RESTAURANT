INSERT INTO permission VALUES ('lan.manage');
INSERT INTO role_permission VALUES ('owner', 'lan.manage');

CREATE TABLE lan_config (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0, 1)),
  port INTEGER NOT NULL DEFAULT 8443 CHECK(port BETWEEN 1024 AND 65535 AND port != 5173),
  bind_addresses TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(bind_addresses)),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
  updated_at TEXT NOT NULL,
  updated_by TEXT REFERENCES app_user(id)
) STRICT;

INSERT INTO lan_config(singleton, enabled, port, bind_addresses, version, updated_at, updated_by)
VALUES (1, 0, 8443, '[]', 1, '1970-01-01T00:00:00.000Z', NULL);

CREATE TABLE lan_pairing_window (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  code_digest TEXT NOT NULL,
  code_hint TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_by TEXT NOT NULL REFERENCES app_user(id),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE lan_device (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 80),
  status TEXT NOT NULL CHECK(status IN ('pending', 'active', 'revoked')),
  verification_code TEXT NOT NULL CHECK(length(verification_code) = 6),
  enrollment_digest TEXT,
  secret_digest TEXT,
  requested_ip TEXT NOT NULL,
  last_ip TEXT,
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  authorized_at TEXT,
  authorized_by TEXT REFERENCES app_user(id),
  revoked_at TEXT,
  revoked_by TEXT REFERENCES app_user(id),
  last_seen_at TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0)
) STRICT;

CREATE INDEX lan_device_status_idx ON lan_device(status, created_at DESC);

CREATE TABLE lan_throttle (
  key TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL CHECK(attempts >= 0),
  window_start INTEGER NOT NULL
) STRICT;

CREATE TABLE lan_operation (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES lan_device(id),
  actor_id TEXT NOT NULL REFERENCES app_user(id),
  channel TEXT NOT NULL,
  digest TEXT NOT NULL,
  response_json TEXT NOT NULL CHECK(json_valid(response_json)),
  created_at TEXT NOT NULL
) STRICT;

CREATE INDEX lan_operation_created_idx ON lan_operation(created_at DESC);

CREATE TABLE lan_access_log (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  event TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('ok', 'denied', 'rate_limit', 'error')),
  remote_ip TEXT NOT NULL,
  device_id TEXT REFERENCES lan_device(id),
  username TEXT,
  detail TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE INDEX lan_access_log_created_idx ON lan_access_log(created_at DESC, id DESC);
