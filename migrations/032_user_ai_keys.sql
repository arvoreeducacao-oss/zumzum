CREATE TABLE user_ai_keys (
  user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  key_sealed text NOT NULL,
  key_suffix text NOT NULL,
  last_used_at timestamptz,
  failed_at timestamptz,
  failure_code text,
  failed_notes integer NOT NULL DEFAULT 0,
  notice_dismissed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
