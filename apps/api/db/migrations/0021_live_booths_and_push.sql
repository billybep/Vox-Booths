-- 0021 Live booths, doorbell and web push (Product Audit WP6; PDF retention: "live now" and doorbell alerts).
-- push_subscriptions: one row per browser that turned on notifications for a signed-in member. The endpoint is the
--   browser's own push URL (unique per browser); p256dh and auth are its public encryption keys, not secrets of ours.
--   If another member signs in on the same browser and turns notifications on, the row moves to them (upsert).
-- doorbell_rings: a signed-in member "rings the doorbell" of an approved shop; the API pushes an alert to the shop owner.
--   Kept for the seller's recent-rings list and for the per-member limit (one ring per shop every 10 minutes).
-- live_sessions: a seller's live video session (LiveKit room). At most one open session per shop (ended_at IS NULL);
--   last_seen_at is the seller page's heartbeat, so a session whose page closed stops counting as live after a short
--   grace period without any scheduler. notified_at marks the "live now" push to followers, sent once per session.
-- Like 0018, row level security stays off; the API filters every member and seller query by the session's user or
-- shop, and vb_app gets only the privileges it needs. Additive only: three new tables, no existing column, grant or
-- row changes. Deleting a member or shop (never done by the API) removes their rows with them.

CREATE TABLE voxbazaar.push_subscriptions (
  endpoint     text PRIMARY KEY CHECK (char_length(endpoint) BETWEEN 10 AND 1000 AND endpoint LIKE 'https://%'),
  user_id      text NOT NULL REFERENCES voxbazaar.users(id) ON DELETE CASCADE,
  p256dh       text NOT NULL CHECK (char_length(p256dh) BETWEEN 80 AND 100),
  auth         text NOT NULL CHECK (char_length(auth) BETWEEN 16 AND 32),
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX push_subscriptions_user_idx ON voxbazaar.push_subscriptions (user_id);

CREATE TABLE voxbazaar.doorbell_rings (
  id       text PRIMARY KEY CHECK (char_length(id) BETWEEN 4 AND 64),
  shop_id  text NOT NULL REFERENCES voxbazaar.shops(id) ON DELETE CASCADE,
  user_id  text NOT NULL REFERENCES voxbazaar.users(id) ON DELETE CASCADE,
  rung_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX doorbell_rings_shop_idx ON voxbazaar.doorbell_rings (shop_id, rung_at DESC);
CREATE INDEX doorbell_rings_member_idx ON voxbazaar.doorbell_rings (user_id, shop_id, rung_at DESC);

CREATE TABLE voxbazaar.live_sessions (
  id           text PRIMARY KEY CHECK (char_length(id) BETWEEN 4 AND 64),
  shop_id      text NOT NULL REFERENCES voxbazaar.shops(id) ON DELETE CASCADE,
  title        text NOT NULL DEFAULT '' CHECK (char_length(title) <= 120),
  room         text NOT NULL UNIQUE CHECK (char_length(room) BETWEEN 4 AND 100),
  started_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  ended_at     timestamptz,
  notified_at  timestamptz,
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE UNIQUE INDEX live_sessions_one_open_idx ON voxbazaar.live_sessions (shop_id) WHERE ended_at IS NULL;
CREATE INDEX live_sessions_open_idx ON voxbazaar.live_sessions (last_seen_at) WHERE ended_at IS NULL;

REVOKE ALL ON TABLE voxbazaar.push_subscriptions, voxbazaar.doorbell_rings, voxbazaar.live_sessions FROM PUBLIC, vb_app;
GRANT SELECT, DELETE ON TABLE voxbazaar.push_subscriptions TO vb_app;
GRANT INSERT (endpoint, user_id, p256dh, auth) ON voxbazaar.push_subscriptions TO vb_app;
GRANT UPDATE (user_id, p256dh, auth, last_used_at) ON voxbazaar.push_subscriptions TO vb_app;
GRANT SELECT ON TABLE voxbazaar.doorbell_rings TO vb_app;
GRANT INSERT (id, shop_id, user_id) ON voxbazaar.doorbell_rings TO vb_app;
GRANT SELECT ON TABLE voxbazaar.live_sessions TO vb_app;
GRANT INSERT (id, shop_id, title, room) ON voxbazaar.live_sessions TO vb_app;
GRANT UPDATE (last_seen_at, ended_at, notified_at) ON voxbazaar.live_sessions TO vb_app;
