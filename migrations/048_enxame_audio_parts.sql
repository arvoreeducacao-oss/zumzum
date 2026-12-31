CREATE TABLE enxame_audio_parts (
  meeting_id text NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('mic', 'tab')),
  pass text NOT NULL CHECK (pass IN ('chunk', 'whole')),
  at bigint NOT NULL,
  mime text NOT NULL,
  bytes integer NOT NULL CHECK (bytes > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  signature text NOT NULL,
  file_path text NOT NULL,
  received_at timestamptz NOT NULL,
  sent_at timestamptz,
  PRIMARY KEY (meeting_id, source, pass, at)
);

CREATE INDEX enxame_audio_parts_received ON enxame_audio_parts (received_at);
