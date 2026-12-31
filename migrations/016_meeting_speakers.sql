CREATE TABLE meeting_speakers (
  meeting_id text NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
  speaker text NOT NULL,
  original_label text,
  user_id uuid REFERENCES users (id) ON DELETE SET NULL,
  email text,
  origin text NOT NULL CHECK (origin IN ('manual', 'recorder', 'meet', 'calendar', 'ai')),
  user_match text CHECK (user_match IN ('email', 'name')),
  meet_participant_id text,
  confirmed_by uuid REFERENCES users (id) ON DELETE SET NULL,
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (meeting_id, speaker)
);

CREATE INDEX meeting_speakers_user_idx ON meeting_speakers (user_id) WHERE user_id IS NOT NULL;
