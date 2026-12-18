-- Append-only audit trail. Uses the live schema queried by
-- apps/api/src/routes/admin/audit-log.ts (actor_id / entity / entity_key /
-- before / after), the same shape as apps/api/migrations/00000-initial.sql.
-- The older entity_type / entity_id / metadata shape is intentionally gone so
-- this migration cannot create a table that conflicts with the live one.
CREATE TABLE IF NOT EXISTS audit_log (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id   UUID REFERENCES users(id) ON DELETE SET NULL,
  action     TEXT NOT NULL,
  entity     TEXT NOT NULL,
  entity_key TEXT,
  before     JSONB,
  after      JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_log_actor_id   ON audit_log (actor_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_entity     ON audit_log (entity, entity_key);
CREATE INDEX IF NOT EXISTS idx_audit_log_action     ON audit_log (action);
CREATE INDEX IF NOT EXISTS idx_audit_log_created_at ON audit_log (created_at DESC);
