CREATE TABLE sealed_capture_receipts (
  from_meeting_id text NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
  to_meeting_id text NOT NULL,
  to_user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  delivered_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (from_meeting_id, to_meeting_id)
);
