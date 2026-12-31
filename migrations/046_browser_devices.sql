ALTER TABLE device_tokens
  DROP CONSTRAINT device_tokens_kind_check,
  ADD CONSTRAINT device_tokens_kind_check CHECK (kind IN ('extension', 'mcp', 'app', 'web'));
