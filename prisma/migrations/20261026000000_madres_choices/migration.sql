-- The menu lives in the database: each row is one protein or one plate side.
-- data repeats its category so every entry stays self-describing on its own.
CREATE TABLE madres_choices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category TEXT NOT NULL CHECK (category IN ('protein', 'side')),
  position INTEGER NOT NULL CHECK (position >= 0),
  data JSONB NOT NULL,
  CHECK (jsonb_typeof(data) = 'object'),
  -- COALESCE, because a CHECK that evaluates to NULL would let a missing key through.
  CHECK (COALESCE(data->>'category' = category, false)),
  CHECK (COALESCE(jsonb_typeof(data->'displayName') = 'string', false))
);
CREATE UNIQUE INDEX madres_choices_name_key ON madres_choices (category, lower(data->>'displayName'));
CREATE INDEX madres_choices_position_idx ON madres_choices (category, position);

-- Bumped by every menu change so builders notice without reloading.
ALTER TABLE station ADD COLUMN menu_revision BIGINT NOT NULL DEFAULT 0;

-- The opening menu; edit it on the tailnet admin page's Menu tab.
INSERT INTO madres_choices (category, position, data) VALUES
  ('protein', 0, '{"category": "protein", "displayName": "Asada"}'),
  ('protein', 1, '{"category": "protein", "displayName": "Chicken"}'),
  ('protein', 2, '{"category": "protein", "displayName": "Chorizo"}'),
  ('protein', 3, '{"category": "protein", "displayName": "Adobada"}'),
  ('side', 0, '{"category": "side", "displayName": "Grilled onions"}'),
  ('side', 1, '{"category": "side", "displayName": "Grilled peppers"}');
