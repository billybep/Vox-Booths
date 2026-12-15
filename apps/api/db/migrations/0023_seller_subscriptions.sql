-- 0023 Seller subscriptions: the Premium Booth plan ($19.99 a month, brief §3 and PDF §4) billed with Stripe Billing on
-- the platform account. One row per shop that chose a plan: "stay on Starter" (free) or Premium through Stripe.
--
-- Money rules (CLAUDE.md 1, 2, 4): the price is integer cents and comes from Stripe's Price object, which the API checks
-- against the published price before it starts a checkout. A subscription is a platform charge to the seller; it never
-- touches buyer orders, vendor_orders or seller transfers.
--
-- Statuses (rule 9): Stripe owns the subscription lifecycle, so the statuses are Stripe's, enumerated here. A trigger
-- refuses to bring back a subscription that Stripe ended (canceled, incomplete_expired) under the same Stripe id, and
-- records every status change in shop_subscription_history. A new subscription after a cancellation gets a new id.
-- Out-of-order webhooks: last_event_at only moves forward; the API ignores an event older than the stored one.
--
-- Tenant isolation (rule 8): one row per shop (shop_id is the key, and vb_app cannot change it). Like 0018, 0021 and
-- 0022, row level security stays off; the API filters by the session's shop. No grants to PUBLIC, anon or authenticated.
--
-- Additive: no existing table changes, so an API without the subscription routes keeps working unchanged.

CREATE TABLE voxbazaar.shop_subscriptions (
  shop_id                text PRIMARY KEY REFERENCES voxbazaar.shops(id) ON DELETE RESTRICT,
  plan                   text NOT NULL CHECK (plan IN ('starter', 'premium')),
  starter_chosen_at      timestamptz,
  stripe_customer_id     text UNIQUE CHECK (stripe_customer_id ~ '^cus_[A-Za-z0-9]{1,250}$'),
  stripe_subscription_id text UNIQUE CHECK (stripe_subscription_id ~ '^sub_[A-Za-z0-9]{1,250}$'),
  status                 text NOT NULL DEFAULT 'none' CHECK (status IN (
                           'none', 'incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'unpaid', 'canceled', 'paused')),
  price_cents            integer CHECK (price_cents IS NULL OR price_cents >= 0),
  current_period_end     timestamptz,
  cancel_at_period_end   boolean NOT NULL DEFAULT false,
  livemode               boolean NOT NULL DEFAULT false,
  last_event_at          timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  -- A Stripe subscription belongs to a Stripe customer.
  CHECK (stripe_subscription_id IS NULL OR stripe_customer_id IS NOT NULL),
  -- Only a row with a Stripe subscription has a Stripe status.
  CHECK ((status = 'none') = (stripe_subscription_id IS NULL))
);

CREATE TABLE voxbazaar.shop_subscription_history (
  id                     bigserial PRIMARY KEY,
  shop_id                text NOT NULL REFERENCES voxbazaar.shops(id) ON DELETE RESTRICT,
  stripe_subscription_id text,
  from_status            text,
  to_status              text NOT NULL,
  plan                   text NOT NULL,
  at                     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX shop_subscription_history_shop_idx ON voxbazaar.shop_subscription_history (shop_id, at DESC);

CREATE FUNCTION voxbazaar.shop_subscriptions_check() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, voxbazaar, pg_temp
AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.shop_id <> OLD.shop_id THEN
      RAISE EXCEPTION 'VBX_SUBSCRIPTION_SHOP_IMMUTABLE' USING ERRCODE = '23514';
    END IF;
    IF OLD.stripe_customer_id IS NOT NULL AND NEW.stripe_customer_id IS DISTINCT FROM OLD.stripe_customer_id THEN
      RAISE EXCEPTION 'VBX_SUBSCRIPTION_CUSTOMER_IMMUTABLE' USING ERRCODE = '23514';
    END IF;
    IF NEW.stripe_subscription_id IS NOT DISTINCT FROM OLD.stripe_subscription_id
       AND OLD.status IN ('canceled', 'incomplete_expired') AND NEW.status <> OLD.status THEN
      RAISE EXCEPTION 'VBX_SUBSCRIPTION_ENDED: % cannot become %', OLD.status, NEW.status USING ERRCODE = '23514';
    END IF;
    IF OLD.last_event_at IS NOT NULL AND (NEW.last_event_at IS NULL OR NEW.last_event_at < OLD.last_event_at) THEN
      RAISE EXCEPTION 'VBX_SUBSCRIPTION_STALE_EVENT' USING ERRCODE = '23514';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$fn$;
CREATE TRIGGER shop_subscriptions_check BEFORE INSERT OR UPDATE ON voxbazaar.shop_subscriptions
  FOR EACH ROW EXECUTE FUNCTION voxbazaar.shop_subscriptions_check();

CREATE FUNCTION voxbazaar.shop_subscriptions_record() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, voxbazaar, pg_temp
AS $fn$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status OR NEW.plan IS DISTINCT FROM OLD.plan
     OR NEW.stripe_subscription_id IS DISTINCT FROM OLD.stripe_subscription_id THEN
    INSERT INTO voxbazaar.shop_subscription_history (shop_id, stripe_subscription_id, from_status, to_status, plan)
    VALUES (NEW.shop_id, NEW.stripe_subscription_id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END, NEW.status, NEW.plan);
  END IF;
  RETURN NULL;
END
$fn$;
CREATE TRIGGER shop_subscriptions_record AFTER INSERT OR UPDATE ON voxbazaar.shop_subscriptions
  FOR EACH ROW EXECUTE FUNCTION voxbazaar.shop_subscriptions_record();

-- Privileges. vb_app reads both tables, creates a shop's row and updates the Stripe-driven fields; it never changes
-- shop_id and never writes the history (the trigger does).
REVOKE ALL ON TABLE voxbazaar.shop_subscriptions, voxbazaar.shop_subscription_history FROM PUBLIC, vb_app;
REVOKE ALL ON SEQUENCE voxbazaar.shop_subscription_history_id_seq FROM PUBLIC, vb_app;
GRANT SELECT ON TABLE voxbazaar.shop_subscriptions, voxbazaar.shop_subscription_history TO vb_app;
GRANT INSERT (shop_id, plan, starter_chosen_at, stripe_customer_id, livemode) ON voxbazaar.shop_subscriptions TO vb_app;
GRANT UPDATE (plan, starter_chosen_at, stripe_customer_id, stripe_subscription_id, status, price_cents, current_period_end,
  cancel_at_period_end, livemode, last_event_at) ON voxbazaar.shop_subscriptions TO vb_app;
REVOKE EXECUTE ON FUNCTION voxbazaar.shop_subscriptions_check() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION voxbazaar.shop_subscriptions_record() FROM PUBLIC;
