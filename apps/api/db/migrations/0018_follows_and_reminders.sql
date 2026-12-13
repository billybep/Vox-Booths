-- 0018 Follow a maker and Bazaar Day reminders (PDF retention feature 1; Product Audit WP7, email part).
-- shop_follows: a signed-in member follows an approved shop. bazaar_reminders: a signed-in member asks to be emailed
-- before a published Bazaar Day starts (once about 24 hours before, once about 15 minutes before). The API always takes
-- the member from the session and filters every read and delete by it; no route takes a user id from the request.
-- Like the member-owned tables of 0001 (orders, threads), row level security stays off and vb_app gets only the
-- privileges it needs: no UPDATE on follows, and on reminders only the two "sent" stamps, which the reminder sender sets
-- with one conditional UPDATE per reminder so two API instances never send the same email twice.
-- Additive only: two new tables, no existing column, grant or row changes. Deleting a member or shop (never done by the
-- API) removes their follows and reminders with them.

CREATE TABLE voxbazaar.shop_follows (
  user_id    text NOT NULL REFERENCES voxbazaar.users(id) ON DELETE CASCADE,
  shop_id    text NOT NULL REFERENCES voxbazaar.shops(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, shop_id)
);
CREATE INDEX shop_follows_shop_idx ON voxbazaar.shop_follows (shop_id);

CREATE TABLE voxbazaar.bazaar_reminders (
  user_id            text NOT NULL REFERENCES voxbazaar.users(id) ON DELETE CASCADE,
  event_id           text NOT NULL REFERENCES voxbazaar.bazaar_events(id) ON DELETE CASCADE,
  created_at         timestamptz NOT NULL DEFAULT now(),
  day_before_sent_at timestamptz,
  starting_sent_at   timestamptz,
  PRIMARY KEY (user_id, event_id)
);
CREATE INDEX bazaar_reminders_pending_idx ON voxbazaar.bazaar_reminders (event_id) WHERE starting_sent_at IS NULL;

REVOKE ALL ON TABLE voxbazaar.shop_follows, voxbazaar.bazaar_reminders FROM PUBLIC, vb_app;
GRANT SELECT, DELETE ON TABLE voxbazaar.shop_follows, voxbazaar.bazaar_reminders TO vb_app;
GRANT INSERT (user_id, shop_id) ON voxbazaar.shop_follows TO vb_app;
GRANT INSERT (user_id, event_id) ON voxbazaar.bazaar_reminders TO vb_app;
GRANT UPDATE (day_before_sent_at, starting_sent_at) ON voxbazaar.bazaar_reminders TO vb_app;
