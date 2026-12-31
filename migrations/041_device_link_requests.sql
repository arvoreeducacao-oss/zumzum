CREATE TABLE device_link_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  requester_token_id uuid NOT NULL REFERENCES device_tokens (id) ON DELETE CASCADE,
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
  ephemeral_public bytea NOT NULL CHECK (octet_length(ephemeral_public) = 32),
  commitment bytea NOT NULL CHECK (octet_length(commitment) = 32),
  approver_nonce bytea CHECK (approver_nonce IS NULL OR octet_length(approver_nonce) = 32),
  requester_nonce bytea CHECK (requester_nonce IS NULL OR octet_length(requester_nonce) = 32),
  sealed_payload bytea CHECK (sealed_payload IS NULL OR octet_length(sealed_payload) = 112),
  signature bytea CHECK (signature IS NULL OR octet_length(signature) = 64),
  failed_attempts smallint NOT NULL DEFAULT 0 CHECK (failed_attempts BETWEEN 0 AND 3),
  recent_requests smallint NOT NULL DEFAULT 1 CHECK (recent_requests BETWEEN 1 AND 5),
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CHECK ((sealed_payload IS NULL) = (signature IS NULL)),
  CHECK (sealed_payload IS NULL OR (approver_nonce IS NOT NULL AND requester_nonce IS NOT NULL)),
  CHECK (cancelled_at IS NULL OR sealed_payload IS NULL)
);

CREATE INDEX device_link_requests_expires_idx ON device_link_requests (expires_at);
