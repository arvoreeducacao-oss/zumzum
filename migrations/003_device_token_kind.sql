ALTER TABLE device_tokens
  ADD COLUMN kind text NOT NULL DEFAULT 'extension'
  CONSTRAINT device_tokens_kind_check CHECK (kind IN ('extension', 'mcp'));

CREATE INDEX device_tokens_user_kind_idx ON device_tokens (user_id, kind);
