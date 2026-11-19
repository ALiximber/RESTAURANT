INSERT INTO permission VALUES ('catalog.manage');
INSERT INTO role_permission VALUES ('owner','catalog.manage'),('manager','catalog.manage');
CREATE TABLE category (
 id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, icon TEXT NOT NULL,
 position INTEGER NOT NULL CHECK(position>=0), active INTEGER NOT NULL CHECK(active IN(0,1)),
 version INTEGER NOT NULL CHECK(version>0), updated_by TEXT NOT NULL REFERENCES app_user(id)
) STRICT;
CREATE TABLE product (
 id TEXT PRIMARY KEY, category_id TEXT NOT NULL REFERENCES category(id), name TEXT NOT NULL,
 description TEXT NOT NULL, sku TEXT NOT NULL COLLATE NOCASE UNIQUE,
 price INTEGER NOT NULL CHECK(price BETWEEN 0 AND 999999999), image TEXT,
 active INTEGER NOT NULL CHECK(active IN(0,1)), available INTEGER NOT NULL CHECK(available IN(0,1)),
 variants TEXT NOT NULL CHECK(json_valid(variants)), extras TEXT NOT NULL CHECK(json_valid(extras)),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL REFERENCES app_user(id),
 version INTEGER NOT NULL CHECK(version>0)
) STRICT;
CREATE INDEX product_category_name ON product(category_id,name COLLATE NOCASE,id);
