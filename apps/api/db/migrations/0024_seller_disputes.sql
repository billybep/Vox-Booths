-- 0024 Seller disputes: chargeback protection for the platform (Stripe Connect, separate charges and transfers).
-- When a buyer's bank opens a dispute (chargeback) on a platform charge, Stripe takes the disputed amount from the
-- platform balance. This table records, per shop order (vendor_order), its share of the dispute and how much of it the
-- seller has already been paid, so that Marketplace Admin can recover it and the shop's further transfers wait.
--
-- Money rules (CLAUDE.md 1, 2, 4): every amount is integer cents, computed by the API. amount_cents is the shop order's
-- share of the disputed amount; transferred_cents is what was already transferred to the seller for that shop order;
-- recovery_cents = least(amount_cents, transferred_cents) is the most that can be recovered from the seller.
-- Nothing here moves money: recovery (a Stripe transfer reversal) is done by staff and recorded as 'recovered'.
--
-- Statuses (rule 9): open -> won | lost (from Stripe), lost -> recovered | written_off (from Marketplace Admin).
-- won, recovered and written_off are final. A trigger refuses any other change and records every status change in
-- seller_dispute_history. While a shop has an 'open' or 'lost' row, its seller transfers are held (DISPUTE_HOLD).
--
-- Tenant isolation (rule 8): the API reads a shop's rows by shop_id only. Like 0018 and 0021-0023, row level security
-- stays off. No grants to PUBLIC, anon or authenticated.
--
-- Additive: no existing table changes, so an API without the dispute code keeps working unchanged.

CREATE TABLE voxbazaar.seller_disputes (
  id                 text PRIMARY KEY CHECK (id ~ '^sdp_[A-Za-z0-9_-]{1,60}$'),
  stripe_dispute_id  text NOT NULL CHECK (stripe_dispute_id ~ '^(dp|du)_[A-Za-z0-9]{1,250}$'),
  stripe_charge_id   text NOT NULL CHECK (stripe_charge_id ~ '^(ch|py)_[A-Za-z0-9]{1,250}$'),
  order_id           text NOT NULL REFERENCES voxbazaar.orders(id) ON DELETE RESTRICT,
  vendor_order_id    text NOT NULL REFERENCES voxbazaar.vendor_orders(id) ON DELETE RESTRICT,
  shop_id            text NOT NULL REFERENCES voxbazaar.shops(id) ON DELETE RESTRICT,
  amount_cents       integer NOT NULL CHECK (amount_cents >= 0),
  transferred_cents  integer NOT NULL CHECK (transferred_cents >= 0),
  recovery_cents     integer NOT NULL CHECK (recovery_cents >= 0 AND recovery_cents <= amount_cents AND recovery_cents <= transferred_cents),
  reason             text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 60),
  status             text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'won', 'lost', 'recovered', 'written_off')),
  note               text NOT NULL DEFAULT '' CHECK (char_length(note) <= 500),
  resolved_by        text,
  resolved_at        timestamptz,
  livemode           boolean NOT NULL DEFAULT false,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (stripe_dispute_id, vendor_order_id),
  CHECK ((status IN ('recovered', 'written_off')) = (resolved_at IS NOT NULL))
);
CREATE INDEX seller_disputes_shop_idx ON voxbazaar.seller_disputes (shop_id, status);
CREATE INDEX seller_disputes_status_idx ON voxbazaar.seller_disputes (status, created_at DESC);

CREATE TABLE voxbazaar.seller_dispute_history (
  id                 bigserial PRIMARY KEY,
  seller_dispute_id  text NOT NULL REFERENCES voxbazaar.seller_disputes(id) ON DELETE RESTRICT,
  from_status        text,
  to_status          text NOT NULL,
  actor              text,
  at                 timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX seller_dispute_history_dispute_idx ON voxbazaar.seller_dispute_history (seller_dispute_id, at);

CREATE FUNCTION voxbazaar.seller_disputes_check() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, voxbazaar, pg_temp
AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('open', 'won', 'lost') THEN
      RAISE EXCEPTION 'VBX_DISPUTE_INVALID_START: %', NEW.status USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.id <> OLD.id OR NEW.stripe_dispute_id <> OLD.stripe_dispute_id OR NEW.stripe_charge_id <> OLD.stripe_charge_id
       OR NEW.order_id <> OLD.order_id OR NEW.vendor_order_id <> OLD.vendor_order_id OR NEW.shop_id <> OLD.shop_id
       OR NEW.amount_cents <> OLD.amount_cents OR NEW.transferred_cents <> OLD.transferred_cents
       OR NEW.recovery_cents <> OLD.recovery_cents OR NEW.livemode <> OLD.livemode THEN
      RAISE EXCEPTION 'VBX_DISPUTE_IMMUTABLE' USING ERRCODE = '23514';
    END IF;
    IF NEW.status <> OLD.status AND NOT (
         (OLD.status = 'open' AND NEW.status IN ('won', 'lost'))
      OR (OLD.status = 'lost' AND NEW.status IN ('recovered', 'written_off'))) THEN
      RAISE EXCEPTION 'VBX_DISPUTE_TRANSITION: % cannot become %', OLD.status, NEW.status USING ERRCODE = '23514';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$fn$;
CREATE TRIGGER seller_disputes_check BEFORE INSERT OR UPDATE ON voxbazaar.seller_disputes
  FOR EACH ROW EXECUTE FUNCTION voxbazaar.seller_disputes_check();

CREATE FUNCTION voxbazaar.seller_disputes_record() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, voxbazaar, pg_temp
AS $fn$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO voxbazaar.seller_dispute_history (seller_dispute_id, from_status, to_status, actor)
    VALUES (NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END, NEW.status, COALESCE(NEW.resolved_by, 'stripe'));
  END IF;
  RETURN NULL;
END
$fn$;
CREATE TRIGGER seller_disputes_record AFTER INSERT OR UPDATE ON voxbazaar.seller_disputes
  FOR EACH ROW EXECUTE FUNCTION voxbazaar.seller_disputes_record();

-- Privileges. vb_app reads both tables, records a dispute and updates only the status fields; the history is written
-- by the trigger.
REVOKE ALL ON TABLE voxbazaar.seller_disputes, voxbazaar.seller_dispute_history FROM PUBLIC, vb_app;
REVOKE ALL ON SEQUENCE voxbazaar.seller_dispute_history_id_seq FROM PUBLIC, vb_app;
GRANT SELECT ON TABLE voxbazaar.seller_disputes, voxbazaar.seller_dispute_history TO vb_app;
GRANT INSERT (id, stripe_dispute_id, stripe_charge_id, order_id, vendor_order_id, shop_id, amount_cents, transferred_cents,
  recovery_cents, reason, status, livemode) ON voxbazaar.seller_disputes TO vb_app;
GRANT UPDATE (status, note, resolved_by, resolved_at) ON voxbazaar.seller_disputes TO vb_app;
REVOKE EXECUTE ON FUNCTION voxbazaar.seller_disputes_check() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION voxbazaar.seller_disputes_record() FROM PUBLIC;
