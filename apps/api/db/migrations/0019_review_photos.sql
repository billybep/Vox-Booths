-- 0019 Review photos (Product Audit WP8). A buyer may attach up to 3 photos to the review of an item they received.
-- One jsonb column on reviews, the same representation as products.images: an array of storage URLs. The API validates
-- first (at most 3, each one this buyer's own upload for this order, see POST /api/reviews/photos) and returns 422; the
-- constraint below is only the safety net for the shape: an array of at most 3 strings, small enough to hold 3 URLs.
-- Photos are written once, when the review is created: vb_app already has table-level INSERT on reviews (0004), and gets
-- no UPDATE on this column. Moderation stays whole-review (status = 'removed'); buyers and visitors see photos only on
-- published reviews. Additive only: existing rows get '[]', no existing column, grant or row changes.

ALTER TABLE voxbazaar.reviews
  ADD COLUMN photos jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD CONSTRAINT reviews_photos_shape CHECK (
    coalesce(jsonb_typeof(photos), '') = 'array'
    AND jsonb_array_length(photos) <= 3
    AND NOT jsonb_path_exists(photos, '$[*] ? (@.type() != "string")')
    AND pg_column_size(photos) <= 8192
  );
