CREATE TABLE connector_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_name text NOT NULL CHECK (char_length(client_name) BETWEEN 1 AND 80),
  public_key bytea NOT NULL CHECK (octet_length(public_key) = 32),
  signature bytea NOT NULL CHECK (octet_length(signature) = 64),
  token_id uuid UNIQUE REFERENCES device_tokens (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX connector_keys_user_idx ON connector_keys (user_id);

CREATE TABLE meeting_connector_wraps (
  connector_id uuid NOT NULL REFERENCES connector_keys (id) ON DELETE CASCADE,
  meeting_id text NOT NULL REFERENCES meeting_e2e (meeting_id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('owner', 'summary', 'transcript')),
  wrap bytea NOT NULL CHECK (octet_length(wrap) = 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (connector_id, meeting_id, kind)
);

CREATE INDEX meeting_connector_wraps_meeting_idx ON meeting_connector_wraps (meeting_id);

CREATE TABLE connector_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_name text NOT NULL CHECK (char_length(client_name) BETWEEN 1 AND 80),
  redirect_uri text NOT NULL,
  code_challenge text NOT NULL,
  browser_key bytea NOT NULL CHECK (octet_length(browser_key) = 32),
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'approved', 'denied', 'used')),
  connector_id uuid REFERENCES connector_keys (id) ON DELETE CASCADE,
  sealed_secret bytea CHECK (sealed_secret IS NULL OR octet_length(sealed_secret) = 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CHECK (status <> 'approved' OR (connector_id IS NOT NULL AND sealed_secret IS NOT NULL))
);

CREATE INDEX connector_requests_user_idx ON connector_requests (user_id, status);
CREATE INDEX connector_requests_expires_idx ON connector_requests (expires_at);

ALTER TABLE oauth_codes ADD COLUMN connector_request_id uuid REFERENCES connector_requests (id) ON DELETE CASCADE;
