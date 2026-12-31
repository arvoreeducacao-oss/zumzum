CREATE TABLE meeting_e2e (
  meeting_id text PRIMARY KEY REFERENCES meetings (id) ON DELETE CASCADE,
  format smallint NOT NULL DEFAULT 1 CHECK (format = 1),
  sealed_fields jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(sealed_fields) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE meeting_key_wraps (
  meeting_id text NOT NULL REFERENCES meeting_e2e (meeting_id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('owner', 'summary', 'transcript')),
  user_id uuid NOT NULL,
  key_version integer NOT NULL,
  wrap bytea NOT NULL CHECK (octet_length(wrap) = 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (meeting_id, kind, user_id),
  FOREIGN KEY (user_id, key_version) REFERENCES user_keys (user_id, version) ON DELETE CASCADE
);

CREATE INDEX meeting_key_wraps_user_idx ON meeting_key_wraps (user_id);

CREATE TABLE meeting_transcript_blocks (
  meeting_id text NOT NULL REFERENCES meeting_e2e (meeting_id) ON DELETE CASCADE,
  minute integer NOT NULL CHECK (minute BETWEEN 0 AND 1439),
  sealed text NOT NULL CHECK (sealed LIKE 'e2e:v1:%'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (meeting_id, minute)
);
