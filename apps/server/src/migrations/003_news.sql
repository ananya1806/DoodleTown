CREATE TABLE gazettes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  town_id uuid NOT NULL REFERENCES towns(id) ON DELETE CASCADE,
  date date NOT NULL,
  content jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (town_id, date)
);

CREATE TABLE challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  town_id uuid NOT NULL REFERENCES towns(id) ON DELETE CASCADE,
  title text NOT NULL,
  prompt text NOT NULL,
  keywords jsonb NOT NULL,
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz NOT NULL
);
CREATE INDEX challenges_town_idx ON challenges (town_id, ends_at DESC);

ALTER TABLE buildings ADD COLUMN challenge_id uuid REFERENCES challenges(id) ON DELETE SET NULL;
