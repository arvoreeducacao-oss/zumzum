CREATE TABLE directory_people (
  email text PRIMARY KEY,
  name text NOT NULL DEFAULT '',
  photo_url text,
  synced_at timestamptz NOT NULL DEFAULT now()
);
