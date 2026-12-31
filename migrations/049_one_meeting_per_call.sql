ALTER TABLE meetings ADD COLUMN merged_into text REFERENCES meetings (id) ON DELETE SET NULL;

CREATE INDEX meetings_merged_into_idx ON meetings (merged_into) WHERE merged_into IS NOT NULL;

ALTER TABLE sealed_captures ADD COLUMN one_meeting boolean NOT NULL DEFAULT false;

CREATE TABLE sealed_capture_merges (
  to_meeting_id text NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
  from_meeting_id text NOT NULL REFERENCES meetings (id) ON DELETE CASCADE,
  key_version integer NOT NULL CHECK (key_version > 0),
  wrap bytea NOT NULL CHECK (octet_length(wrap) = 80),
  sealed text NOT NULL CHECK (sealed LIKE 'e2e:v1:%' AND char_length(sealed) <= 4194304),
  signature bytea NOT NULL CHECK (octet_length(signature) = 64),
  delivered_at timestamptz NOT NULL DEFAULT now(),
  imported_at timestamptz,
  PRIMARY KEY (to_meeting_id, from_meeting_id)
);

CREATE INDEX sealed_capture_merges_waiting_idx ON sealed_capture_merges (to_meeting_id) WHERE imported_at IS NULL;
