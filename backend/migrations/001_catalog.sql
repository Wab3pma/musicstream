CREATE TABLE IF NOT EXISTS ms_catalog_entities (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('artists','tracks','releases')),
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ms_external_references (
  provider_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  external_id TEXT NOT NULL,
  entity_id TEXT NOT NULL REFERENCES ms_catalog_entities(id) ON DELETE CASCADE,
  PRIMARY KEY (provider_id, kind, external_id)
);
CREATE INDEX IF NOT EXISTS ms_catalog_kind_idx ON ms_catalog_entities(kind);
CREATE INDEX IF NOT EXISTS ms_external_entity_idx ON ms_external_references(entity_id);
