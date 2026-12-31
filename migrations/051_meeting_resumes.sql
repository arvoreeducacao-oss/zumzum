ALTER TABLE meetings ADD COLUMN resumed_at timestamptz[] NOT NULL DEFAULT '{}';
