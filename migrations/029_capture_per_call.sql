ALTER TABLE meetings ADD COLUMN capture_of text REFERENCES meetings (id) ON DELETE SET NULL;

CREATE TABLE held_call_audio (
  meeting_id text NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('mic', 'tab')),
  started_at bigint NOT NULL,
  mime text NOT NULL,
  bytes integer NOT NULL,
  file_path text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (meeting_id, source, started_at)
);
