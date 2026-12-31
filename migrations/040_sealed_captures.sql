CREATE TABLE sealed_captures (
  meeting_id text PRIMARY KEY REFERENCES meeting_e2e (meeting_id) ON DELETE CASCADE,
  held_tab boolean NOT NULL DEFAULT false,
  from_meeting_id text REFERENCES meetings (id) ON DELETE SET NULL,
  key_version integer CHECK (key_version > 0),
  wrap bytea CHECK (octet_length(wrap) = 80),
  sealed text CHECK (sealed LIKE 'e2e:v1:%' AND char_length(sealed) <= 4194304),
  signature bytea CHECK (octet_length(signature) = 64),
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((delivered_at IS NULL) = (sealed IS NULL) AND (sealed IS NULL) = (wrap IS NULL) AND (wrap IS NULL) = (signature IS NULL) AND (signature IS NULL) = (key_version IS NULL))
);

CREATE INDEX sealed_captures_from_idx ON sealed_captures (from_meeting_id) WHERE from_meeting_id IS NOT NULL;
