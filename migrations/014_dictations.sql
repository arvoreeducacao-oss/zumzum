CREATE TABLE dictations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  mode text NOT NULL CHECK (mode IN ('dictate', 'command')),
  app text NOT NULL DEFAULT '',
  raw text NOT NULL,
  text text NOT NULL,
  words integer NOT NULL DEFAULT 0,
  duration_ms integer NOT NULL DEFAULT 0,
  model text,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE INDEX dictations_user_recent ON dictations (user_id, created_at DESC) WHERE deleted_at IS NULL;
