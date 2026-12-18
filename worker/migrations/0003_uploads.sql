CREATE TABLE package_uploads (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  multipart_id TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  extension TEXT NOT NULL,
  app_id TEXT NOT NULL,
  version TEXT NOT NULL,
  expires INTEGER NOT NULL,
  published_id TEXT
);
CREATE INDEX upload_expiry ON package_uploads(expires);
CREATE TABLE upload_parts (
  upload_id TEXT NOT NULL REFERENCES package_uploads(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  etag TEXT NOT NULL,
  digest TEXT NOT NULL,
  PRIMARY KEY(upload_id, number)
);
