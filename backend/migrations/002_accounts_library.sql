CREATE TABLE IF NOT EXISTS ms_users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  avatar_url TEXT,
  legacy_source TEXT,
  legacy_user_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(legacy_source,legacy_user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS ms_users_email_idx ON ms_users(lower(email));
CREATE UNIQUE INDEX IF NOT EXISTS ms_users_username_idx ON ms_users(lower(username));
CREATE TABLE IF NOT EXISTS ms_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES ms_users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ms_sessions_expiry_idx ON ms_sessions(expires_at);
CREATE TABLE IF NOT EXISTS ms_libraries (
  user_id TEXT PRIMARY KEY REFERENCES ms_users(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 0,
  data JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS ms_library_operations (
  user_id TEXT NOT NULL REFERENCES ms_users(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,operation_id)
);
CREATE TABLE IF NOT EXISTS ms_playlists (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES ms_users(id) ON DELETE CASCADE,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private','public')),
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ms_playlists_owner_idx ON ms_playlists(owner_id);
