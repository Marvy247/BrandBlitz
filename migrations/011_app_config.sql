-- Runtime-tunable config table
CREATE TABLE IF NOT EXISTS app_config (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE TRIGGER app_config_updated_at
  BEFORE UPDATE ON app_config
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Seed default anti-cheat thresholds (no-op if already present)
INSERT INTO app_config (key, value) VALUES
  ('anti_cheat.thresholds', '{"min_human_reaction_ms": 150, "max_human_reaction_ms": 30000}')
ON CONFLICT (key) DO NOTHING;

-- audit_log is defined once, in 007_audit_log.sql (and 00000-initial.sql).

