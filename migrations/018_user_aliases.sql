CREATE TABLE user_aliases (
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  alias text NOT NULL,
  plain_alias text NOT NULL,
  origin text NOT NULL CHECK (origin IN ('self', 'learned', 'slack')),
  created_by uuid REFERENCES users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, plain_alias)
);

CREATE INDEX user_aliases_plain_idx ON user_aliases (plain_alias);
