CREATE TABLE developers (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  assigned TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(assigned))
);
ALTER TABLE apps ADD COLUMN creator_id TEXT REFERENCES users(id);
DROP TABLE IF EXISTS publish_nonces;
