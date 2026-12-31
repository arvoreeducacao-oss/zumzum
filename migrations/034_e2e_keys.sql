CREATE TABLE user_keys (
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  public_identity bytea NOT NULL CHECK (octet_length(public_identity) = 64),
  account_signature bytea NOT NULL CHECK (octet_length(account_signature) = 64),
  endorsement bytea CHECK (endorsement IS NULL OR octet_length(endorsement) = 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, version)
);

CREATE TABLE user_recovery_wraps (
  user_id uuid NOT NULL,
  key_version integer NOT NULL,
  slot smallint NOT NULL CHECK (slot BETWEEN 0 AND 9),
  wrap bytea NOT NULL CHECK (octet_length(wrap) BETWEEN 133 AND 512),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key_version, slot),
  FOREIGN KEY (user_id, key_version) REFERENCES user_keys (user_id, version) ON DELETE CASCADE
);
