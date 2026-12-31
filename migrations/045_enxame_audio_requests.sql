CREATE TABLE enxame_audio_requests (
  meeting_id text PRIMARY KEY REFERENCES meetings (id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested', 'sending', 'sent', 'gone', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  requested_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX enxame_audio_requests_open ON enxame_audio_requests (updated_at) WHERE state IN ('requested', 'sending', 'failed');
