CREATE TABLE meeting_preparations (
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  event_id text NOT NULL,
  title text NOT NULL DEFAULT '',
  starts_at timestamptz,
  on_end_chosen boolean NOT NULL DEFAULT false,
  on_end_folder_id uuid REFERENCES folders (id) ON DELETE SET NULL,
  personal_folder_ids uuid[] NOT NULL DEFAULT '{}',
  my_notes text NOT NULL DEFAULT '',
  meeting_id text REFERENCES meetings (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, event_id)
);
