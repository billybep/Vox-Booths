-- 0017 Live store hours: each shop's weekly schedule of when its maker is at the booth (PDF §3, Phase 1).
-- One jsonb column on shops, like shipping: {"timeZone": IANA zone, "weekly": [{"day": 0-6 (Sunday = 0), "opens": "HH:MM",
-- "closes": "HH:MM"}, ...]}. The API validates every entry (times on the hour or half hour, closes after opens, no overlaps,
-- at most 3 windows a day) before writing; the constraint below only guards the shape. "Open now" is derived from this
-- schedule at read time; nothing about live video is stored here. Additive only: no existing column, grant or row changes.
-- vb_app gets UPDATE on this one column only (its other shops privileges are column-level and stay as they are); the
-- seller route writes it for the seller's own shop. City and state stay the only location data.

ALTER TABLE voxbazaar.shops
  ADD COLUMN store_hours jsonb NOT NULL DEFAULT '{"timeZone":"America/New_York","weekly":[]}'::jsonb,
  ADD CONSTRAINT shops_store_hours_shape CHECK (
    coalesce(jsonb_typeof(store_hours), '') = 'object'
    AND coalesce(jsonb_typeof(store_hours -> 'timeZone'), '') = 'string'
    AND coalesce(jsonb_typeof(store_hours -> 'weekly'), '') = 'array'
    AND jsonb_array_length(store_hours -> 'weekly') <= 21
  );

GRANT UPDATE (store_hours) ON voxbazaar.shops TO vb_app;
