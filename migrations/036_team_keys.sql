CREATE TABLE team_keys (
  folder_id uuid NOT NULL REFERENCES folders (id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  public_key bytea NOT NULL CHECK (octet_length(public_key) = 32),
  created_by uuid NOT NULL,
  creator_key_version integer NOT NULL CHECK (creator_key_version > 0),
  certificate bytea NOT NULL CHECK (octet_length(certificate) = 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (folder_id, version)
);

CREATE TABLE team_key_wraps (
  folder_id uuid NOT NULL,
  team_key_version integer NOT NULL,
  user_id uuid NOT NULL,
  user_key_version integer NOT NULL,
  wrap bytea NOT NULL CHECK (octet_length(wrap) = 80),
  released_by uuid NOT NULL,
  releaser_key_version integer NOT NULL CHECK (releaser_key_version > 0),
  signature bytea NOT NULL CHECK (octet_length(signature) = 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (folder_id, team_key_version, user_id),
  FOREIGN KEY (folder_id, team_key_version) REFERENCES team_keys (folder_id, version) ON DELETE CASCADE,
  FOREIGN KEY (user_id, user_key_version) REFERENCES user_keys (user_id, version) ON DELETE CASCADE
);

CREATE INDEX team_key_wraps_user_idx ON team_key_wraps (user_id);

CREATE TABLE meeting_team_wraps (
  meeting_id text NOT NULL REFERENCES meeting_e2e (meeting_id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('summary', 'transcript')),
  folder_id uuid NOT NULL,
  team_key_version integer NOT NULL,
  wrap bytea NOT NULL CHECK (octet_length(wrap) = 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (meeting_id, kind),
  FOREIGN KEY (folder_id, team_key_version) REFERENCES team_keys (folder_id, version) ON DELETE CASCADE
);

CREATE INDEX meeting_team_wraps_folder_idx ON meeting_team_wraps (folder_id, team_key_version);
