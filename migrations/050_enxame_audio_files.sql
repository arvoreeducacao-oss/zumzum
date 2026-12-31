CREATE TABLE enxame_audio_files (
  meeting_id text PRIMARY KEY REFERENCES meetings (id) ON DELETE CASCADE,
  audio_id uuid NOT NULL UNIQUE,
  key_id uuid NOT NULL,
  envelope text NOT NULL CHECK (envelope ~ '^[A-Za-z0-9_-]{107}$'),
  mime text NOT NULL,
  bytes integer NOT NULL CHECK (bytes > 28),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  file_path text NOT NULL,
  received_at timestamptz NOT NULL,
  sent_at timestamptz
);

CREATE INDEX enxame_audio_files_received ON enxame_audio_files (received_at);
