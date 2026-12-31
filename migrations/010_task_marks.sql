CREATE TABLE task_marks (
  user_id uuid NOT NULL REFERENCES users (id),
  meeting_id text NOT NULL REFERENCES meetings (id),
  task_id text NOT NULL,
  done boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, meeting_id, task_id)
);

CREATE INDEX task_marks_meeting_idx ON task_marks (meeting_id);
