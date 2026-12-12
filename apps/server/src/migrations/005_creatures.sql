-- Exquisite Corpse creatures: 3 players draw head / body / legs, each seeing only a strip of the part above.
CREATE TABLE creature_rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  town_id uuid NOT NULL REFERENCES towns(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode text NOT NULL CHECK (mode IN ('party','solo')),
  status text NOT NULL DEFAULT 'drawing' CHECK (status IN ('drawing','complete')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX creature_rooms_town_idx ON creature_rooms (town_id, status, created_at DESC);

CREATE TABLE creature_parts (
  room_id uuid NOT NULL REFERENCES creature_rooms(id) ON DELETE CASCADE,
  slot int NOT NULL CHECK (slot BETWEEN 0 AND 2),          -- 0 head, 1 body, 2 legs
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('claimed','done')),
  claim_expires_at timestamptz,
  image_key text,
  strip_key text,                                           -- bottom strip, shown only to whoever draws the next part
  PRIMARY KEY (room_id, slot)
);

CREATE TABLE creatures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  town_id uuid NOT NULL REFERENCES towns(id) ON DELETE CASCADE,
  room_id uuid NOT NULL UNIQUE REFERENCES creature_rooms(id) ON DELETE CASCADE,
  image_key text NOT NULL,
  status text NOT NULL DEFAULT 'analyzing' CHECK (status IN ('analyzing','live','rejected')),
  name text,
  entry jsonb,                 -- encyclopedia entry
  reject_reason text,
  home_x real,                 -- where it wanders around (plot units)
  home_y real,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX creatures_town_idx ON creatures (town_id, status);
