ALTER TABLE buildings DROP CONSTRAINT buildings_status_check;
ALTER TABLE buildings ADD CONSTRAINT buildings_status_check CHECK (status IN ('analyzing','live','rejected','hidden'));
ALTER TABLE users ADD COLUMN is_admin boolean NOT NULL DEFAULT false;

CREATE TABLE reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id uuid NOT NULL REFERENCES buildings(id) ON DELETE CASCADE,
  reporter_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (reason IN ('inappropriate','personal_info','spam','other')),
  note text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','dismissed','actioned')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (building_id, reporter_id)
);
CREATE INDEX reports_open_idx ON reports (building_id) WHERE status = 'open';
