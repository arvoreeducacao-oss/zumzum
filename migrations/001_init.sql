CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  default_folder_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz
);

CREATE TABLE folders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  color text NOT NULL DEFAULT 'a',
  created_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

ALTER TABLE users
  ADD CONSTRAINT users_default_folder_fk FOREIGN KEY (default_folder_id) REFERENCES folders (id);

CREATE TABLE folder_members (
  folder_id uuid NOT NULL REFERENCES folders (id),
  user_id uuid NOT NULL REFERENCES users (id),
  added_by uuid REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  PRIMARY KEY (folder_id, user_id)
);

CREATE INDEX folder_members_user_idx ON folder_members (user_id);

CREATE TABLE device_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id),
  token_hash text NOT NULL UNIQUE,
  label text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

CREATE INDEX device_tokens_user_idx ON device_tokens (user_id);

CREATE TABLE templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid REFERENCES users (id),
  folder_id uuid REFERENCES folders (id),
  name text NOT NULL,
  context text NOT NULL DEFAULT '',
  sections jsonb NOT NULL DEFAULT '[]'::jsonb,
  title_keywords text[] NOT NULL DEFAULT '{}',
  builtin boolean NOT NULL DEFAULT false,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT templates_owner_or_builtin CHECK (builtin OR owner_id IS NOT NULL)
);

CREATE INDEX templates_owner_idx ON templates (owner_id);
CREATE INDEX templates_folder_idx ON templates (folder_id);

CREATE TABLE meetings (
  id text PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES users (id),
  title text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT 'recording'
    CHECK (state IN ('recording', 'summarizing', 'ready', 'summary-failed')),
  source text NOT NULL CHECK (source IN ('captions', 'audio')),
  audio_sources text[] NOT NULL DEFAULT '{}',
  visibility text NOT NULL DEFAULT 'private'
    CHECK (visibility IN ('private', 'folder', 'link')),
  folder_id uuid REFERENCES folders (id),
  on_end_folder_id uuid REFERENCES folders (id),
  share_transcript boolean NOT NULL DEFAULT true,
  template_id uuid REFERENCES templates (id),
  ext_room_id text,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  seconds integer NOT NULL DEFAULT 0,
  last_beat_at timestamptz,
  captions_off_at timestamptz,
  ended_reason text,
  summary_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT meetings_folder_visibility CHECK (visibility <> 'folder' OR folder_id IS NOT NULL)
);

CREATE INDEX meetings_owner_idx ON meetings (owner_id, started_at DESC);
CREATE INDEX meetings_folder_idx ON meetings (folder_id, started_at DESC);
CREATE INDEX meetings_recording_idx ON meetings (state) WHERE state = 'recording';
CREATE UNIQUE INDEX meetings_one_live_room_idx ON meetings (owner_id, ext_room_id)
  WHERE ext_room_id IS NOT NULL AND state = 'recording' AND deleted_at IS NULL;

CREATE TABLE transcript_lines (
  id bigserial PRIMARY KEY,
  meeting_id text NOT NULL REFERENCES meetings (id),
  key text NOT NULL,
  at timestamptz NOT NULL,
  source text NOT NULL CHECK (source IN ('caption', 'mic', 'tab')),
  speaker text NOT NULL DEFAULT '',
  text text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transcript_lines_meeting_key UNIQUE (meeting_id, key)
);

CREATE INDEX transcript_lines_meeting_at_idx ON transcript_lines (meeting_id, at, id);

CREATE TABLE audio_chunks (
  id bigserial PRIMARY KEY,
  meeting_id text NOT NULL REFERENCES meetings (id),
  source text NOT NULL CHECK (source IN ('mic', 'tab')),
  at bigint NOT NULL,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'transcribed', 'failed')),
  mime text NOT NULL DEFAULT '',
  bytes integer NOT NULL DEFAULT 0,
  file_path text,
  attempts integer NOT NULL DEFAULT 0,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audio_chunks_meeting_source_at UNIQUE (meeting_id, source, at)
);

CREATE TABLE notes (
  meeting_id text PRIMARY KEY REFERENCES meetings (id),
  my_notes text NOT NULL DEFAULT '',
  generated jsonb,
  template_id uuid REFERENCES templates (id),
  generated_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE note_versions (
  id bigserial PRIMARY KEY,
  meeting_id text NOT NULL REFERENCES meetings (id),
  my_notes text NOT NULL,
  generated jsonb,
  template_id uuid,
  generated_at timestamptz,
  written_at timestamptz NOT NULL,
  replaced_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX note_versions_meeting_idx ON note_versions (meeting_id, id);

CREATE FUNCTION aveia_keep_note_version() RETURNS trigger AS $$
BEGIN
  IF NEW.my_notes IS DISTINCT FROM OLD.my_notes OR NEW.generated IS DISTINCT FROM OLD.generated THEN
    INSERT INTO note_versions (meeting_id, my_notes, generated, template_id, generated_at, written_at)
    VALUES (OLD.meeting_id, OLD.my_notes, OLD.generated, OLD.template_id, OLD.generated_at, OLD.updated_at);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER notes_keep_version
  BEFORE UPDATE ON notes
  FOR EACH ROW EXECUTE FUNCTION aveia_keep_note_version();

CREATE TABLE ask_messages (
  id bigserial PRIMARY KEY,
  meeting_id text REFERENCES meetings (id),
  user_id uuid NOT NULL REFERENCES users (id),
  question text NOT NULL,
  answer text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ask_messages_meeting_idx ON ask_messages (meeting_id, id);
