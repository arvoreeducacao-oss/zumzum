CREATE TABLE enxame_deliveries (
  meeting_id text PRIMARY KEY REFERENCES meetings (id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state IN ('sending', 'sent', 'skipped', 'rejected', 'failed')),
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX enxame_deliveries_retry ON enxame_deliveries (updated_at) WHERE state IN ('sending', 'failed');
