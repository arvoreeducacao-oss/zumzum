ALTER TABLE enxame_deliveries DROP CONSTRAINT enxame_deliveries_state_check;
ALTER TABLE enxame_deliveries ADD CONSTRAINT enxame_deliveries_state_check
  CHECK (state IN ('queued', 'sending', 'sent', 'skipped', 'rejected', 'failed'));

CREATE INDEX enxame_deliveries_queued ON enxame_deliveries (updated_at) WHERE state = 'queued';

CREATE TABLE enxame_resend_runs (
  id text PRIMARY KEY CHECK (id ~ '^[a-z0-9-]{1,40}$'),
  days integer NOT NULL CHECK (days BETWEEN 1 AND 120),
  queued integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
