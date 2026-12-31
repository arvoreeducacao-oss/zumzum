ALTER TABLE device_tokens ADD COLUMN oauth_client text;

CREATE TABLE oauth_codes (
  code_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_name text NOT NULL,
  redirect_uri text NOT NULL,
  code_challenge text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE INDEX oauth_codes_expires_idx ON oauth_codes (expires_at);
