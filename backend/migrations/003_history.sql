CREATE TABLE IF NOT EXISTS ms_listen_history (
  user_id TEXT NOT NULL REFERENCES ms_users(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  track_id TEXT NOT NULL REFERENCES ms_catalog_entities(id),
  listened_at TIMESTAMPTZ NOT NULL,
  listened_seconds DOUBLE PRECISION,
  legacy BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY(user_id,event_id)
);
CREATE INDEX IF NOT EXISTS ms_listen_history_user_idx ON ms_listen_history(user_id,listened_at DESC,event_id);
CREATE TABLE IF NOT EXISTS ms_legacy_imports (
  source TEXT NOT NULL,
  legacy_user_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES ms_users(id),
  stats JSONB NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(source,legacy_user_id)
);
