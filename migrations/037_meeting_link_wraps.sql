CREATE TABLE meeting_link_wraps (
  meeting_id text NOT NULL REFERENCES meeting_e2e (meeting_id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('summary', 'transcript')),
  sealed text NOT NULL CHECK (char_length(sealed) <= 512),
  created_by uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (meeting_id, kind)
);
