ALTER TABLE meetings
  DROP CONSTRAINT meetings_source_check,
  ADD CONSTRAINT meetings_source_check CHECK (source IN ('captions', 'audio', 'app', 'granola'));

ALTER TABLE meetings ADD COLUMN external_id text;

CREATE UNIQUE INDEX meetings_owner_external_idx ON meetings (owner_id, source, external_id)
  WHERE external_id IS NOT NULL;

CREATE TABLE granola_imports (
  user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  granola_email text NOT NULL,
  token_sealed text,
  state text NOT NULL CHECK (state IN ('previewing', 'copying', 'stopped', 'done')),
  folder_ids text[] NOT NULL DEFAULT '{}',
  include_unfiled boolean NOT NULL DEFAULT true,
  include_templates boolean NOT NULL DEFAULT true,
  total integer NOT NULL DEFAULT 0,
  copied integer NOT NULL DEFAULT 0,
  error text,
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
