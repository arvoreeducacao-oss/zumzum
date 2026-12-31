CREATE TABLE speaker_turns (
  id bigserial PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  turn_key text NOT NULL,
  room text NOT NULL DEFAULT '',
  speaker text NOT NULL,
  participant_id text NOT NULL DEFAULT '',
  started_at timestamptz NOT NULL,
  ended_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT speaker_turns_owner_key UNIQUE (owner_id, turn_key),
  CONSTRAINT speaker_turns_order CHECK (ended_at >= started_at)
);

CREATE INDEX speaker_turns_owner_time_idx ON speaker_turns (owner_id, started_at);
