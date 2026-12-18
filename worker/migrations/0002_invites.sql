-- Former OAuth identities cannot authenticate or claim a new account by name.
DELETE FROM sessions;
DROP TABLE devices;
DELETE FROM login_limits;
CREATE TABLE accounts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  username TEXT NOT NULL UNIQUE,
  verifier TEXT NOT NULL,
  invite_hash TEXT NOT NULL UNIQUE,
  owner INTEGER NOT NULL DEFAULT 0 CHECK(owner IN (0,1)),
  disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0,1)),
  CHECK(NOT(owner=1 AND disabled=1))
);
CREATE UNIQUE INDEX one_owner ON accounts(owner) WHERE owner=1;
CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  hash TEXT NOT NULL UNIQUE,
  hint TEXT NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX invite_expiry ON invites(expires);
