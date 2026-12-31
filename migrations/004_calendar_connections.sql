CREATE TABLE calendar_connections (
  user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  google_email text NOT NULL,
  refresh_token_sealed text NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now()
);
