CREATE TABLE users (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  last_login INTEGER NOT NULL
);
CREATE TABLE sessions (
  hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires);
CREATE TABLE devices (
  hash TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  expires INTEGER NOT NULL,
  interval_sec INTEGER NOT NULL,
  poll_after INTEGER NOT NULL
);
CREATE INDEX devices_expiry ON devices(expires);
CREATE TABLE login_limits (
  client TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE TABLE apps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  summary TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  visibility TEXT NOT NULL CHECK (visibility IN ('public','members','selected','owner')),
  allowed TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(allowed)),
  published INTEGER NOT NULL DEFAULT 0 CHECK(published IN (0,1)),
  featured INTEGER NOT NULL DEFAULT 0 CHECK(featured IN (0,1)),
  icon TEXT,
  updated INTEGER NOT NULL
);
CREATE UNIQUE INDEX one_featured ON apps(featured) WHERE featured=1;
CREATE TABLE releases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  changes TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  extension TEXT NOT NULL CHECK(extension IN ('exe','msi')),
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  created INTEGER NOT NULL,
  UNIQUE(app_id,version)
);
CREATE INDEX release_lookup ON releases(app_id,id DESC);
CREATE TABLE favorites (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id,app_id)
);
