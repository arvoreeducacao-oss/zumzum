ALTER TABLE meetings
  DROP CONSTRAINT meetings_visibility_check,
  ADD CONSTRAINT meetings_visibility_check CHECK (visibility IN ('private', 'folder', 'link', 'people'));

CREATE TABLE meeting_shares (
  meeting_id text NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
  email text NOT NULL CHECK (email = lower(email)),
  shared_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (meeting_id, email)
);

CREATE INDEX meeting_shares_email_idx ON meeting_shares (email);
