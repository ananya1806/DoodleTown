CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name text NOT NULL,
  email text UNIQUE,
  is_guest boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE towns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  visibility text NOT NULL CHECK (visibility IN ('public','private')),
  invite_code text UNIQUE,
  owner_id uuid REFERENCES users(id),
  grid_w int NOT NULL,
  grid_h int NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE town_members (
  town_id uuid NOT NULL REFERENCES towns(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner','member')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (town_id, user_id)
);

CREATE TABLE plot_holds (
  town_id uuid NOT NULL REFERENCES towns(id) ON DELETE CASCADE,
  x int NOT NULL,
  y int NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (town_id, x, y)
);

CREATE TABLE buildings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  town_id uuid NOT NULL REFERENCES towns(id) ON DELETE CASCADE,
  x int NOT NULL,
  y int NOT NULL,
  owner_id uuid NOT NULL REFERENCES users(id),
  image_key text NOT NULL,
  strokes_key text NOT NULL,
  status text NOT NULL DEFAULT 'analyzing' CHECK (status IN ('analyzing','live','rejected')),
  name text,
  description text,
  traits jsonb NOT NULL DEFAULT '[]',
  sound jsonb,
  reject_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (town_id, x, y)
);

CREATE TABLE residents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  building_id uuid NOT NULL UNIQUE REFERENCES buildings(id) ON DELETE CASCADE,
  name text NOT NULL,
  personality jsonb NOT NULL,
  quirk text NOT NULL,
  voice text NOT NULL
);
