CREATE TABLE meeting_screenshots (
  id bigserial PRIMARY KEY,
  meeting_id text NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
  at timestamptz NOT NULL,
  mime text NOT NULL CHECK (mime IN ('image/jpeg', 'image/png')),
  bytes integer NOT NULL,
  app_name text NOT NULL DEFAULT '',
  window_title text NOT NULL DEFAULT '',
  image bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meeting_screenshots_meeting_at UNIQUE (meeting_id, at)
);

CREATE INDEX meeting_screenshots_meeting_at_idx ON meeting_screenshots (meeting_id, at, id);
