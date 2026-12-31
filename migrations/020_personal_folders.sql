CREATE TABLE personal_folders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name text NOT NULL,
  plain_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT personal_folders_owner_name UNIQUE (owner_id, plain_name)
);

CREATE TABLE personal_folder_meetings (
  folder_id uuid NOT NULL REFERENCES personal_folders (id) ON DELETE CASCADE,
  meeting_id text NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (folder_id, meeting_id)
);

CREATE INDEX personal_folder_meetings_meeting_idx ON personal_folder_meetings (meeting_id);
