CREATE TABLE web_sealed_parts (
  meeting_id text NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('audio', 'transcript')),
  source text NOT NULL CHECK (source IN ('mic', 'tab', '')),
  seq integer NOT NULL CHECK (seq BETWEEN 0 AND 100000),
  key_version integer NOT NULL CHECK (key_version > 0),
  sealed bytea NOT NULL CHECK (octet_length(sealed) BETWEEN 127 AND 2097152),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (meeting_id, kind, source, seq)
);
