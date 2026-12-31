ALTER TABLE device_tokens
  DROP CONSTRAINT device_tokens_kind_check,
  ADD CONSTRAINT device_tokens_kind_check CHECK (kind IN ('extension', 'mcp', 'app'));

ALTER TABLE meetings
  DROP CONSTRAINT meetings_source_check,
  ADD CONSTRAINT meetings_source_check CHECK (source IN ('captions', 'audio', 'app'));
