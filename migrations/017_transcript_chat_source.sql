ALTER TABLE transcript_lines
  DROP CONSTRAINT transcript_lines_source_check,
  ADD CONSTRAINT transcript_lines_source_check CHECK (source IN ('caption', 'mic', 'tab', 'chat'));
