-- 0022 Shipping with Shippo: ship-from and return addresses, parcel presets, live rate quotes, labels (shipments),
-- tracking history and the Shippo webhook inbox (docs/SHIPPO_INTEGRATION_PLAN.md §2, owner decisions §6a).
--
-- Money rules (CLAUDE.md 1, 2, 4): every amount is integer cents. A label is paid by the company Shippo account and
-- recovered from that vendor order's seller transfer. payout_cents keeps its meaning and its checks (0003, 0007: the
-- seller's earnings, subtotal + shipping - platform fee); label_cost_cents is recorded beside it, and the seller
-- transfer is payout_cents - label_cost_cents (never below 0, checked here). vb_app never writes label_cost_cents:
-- only the SECURITY DEFINER functions below do, under the vendor-order row lock, and they refuse once a seller
-- transfer operation exists, so a transfer is always computed from a settled label cost.
--
-- Privacy (rule 7): shop_addresses holds the seller's private addresses. It is never part of a public DTO; the API
-- reads it only for the owning shop. A return address that is a home address needs the seller's acknowledgement
-- (home_ack_at), because the return address is printed on the parcel the buyer receives.
--
-- Statuses (rule 9): shipment statuses are enumerated, transitions are validated by trigger and recorded in
-- shipment_status_history. Tenant isolation (rule 8): every new row carries shop_id; the functions re-check it.
-- Like 0018 and 0021, row level security stays off; the API filters by the session's shop.
--
-- Additive for the API: shipping_method defaults to 'flat' (pickup is still told by vendor_orders.delivery), and
-- label_cost_cents defaults to 0, so an API without the shipping routes keeps working unchanged.

-- ---------------------------------------------------------------------------------------------------------------
-- Seller addresses (private). One ship-from and one return address per shop.
CREATE TABLE voxbazaar.shop_addresses (
  id                text PRIMARY KEY CHECK (char_length(id) BETWEEN 4 AND 64),
  shop_id           text NOT NULL REFERENCES voxbazaar.shops(id) ON DELETE CASCADE,
  kind              text NOT NULL CHECK (kind IN ('ship_from', 'return')),
  name              text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  line1             text NOT NULL CHECK (char_length(btrim(line1)) BETWEEN 1 AND 120),
  line2             text NOT NULL DEFAULT '' CHECK (char_length(line2) <= 120),
  city              text NOT NULL CHECK (char_length(btrim(city)) BETWEEN 1 AND 80),
  state             text NOT NULL CHECK (state ~ '^[A-Z]{2}$'),
  zip               text NOT NULL CHECK (zip ~ '^[0-9]{5}(-[0-9]{4})?$'),
  phone             text NOT NULL DEFAULT '' CHECK (phone = '' OR phone ~ '^[0-9+() .-]{7,25}$'),
  is_home_address   boolean NOT NULL DEFAULT false,
  home_ack_at       timestamptz,
  shippo_address_id text CHECK (shippo_address_id IS NULL OR shippo_address_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  validated_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, kind),
  -- A home address printed as the return address needs the seller's explicit acknowledgement (owner decision §6a).
  CONSTRAINT shop_addresses_home_return_ack CHECK (NOT (kind = 'return' AND is_home_address) OR home_ack_at IS NOT NULL)
);

-- Package sizes a seller reuses. Integers only: tenths of an inch and ounces (no fractions, no floats).
CREATE TABLE voxbazaar.shop_parcel_presets (
  id               text PRIMARY KEY CHECK (char_length(id) BETWEEN 4 AND 64),
  shop_id          text NOT NULL REFERENCES voxbazaar.shops(id) ON DELETE CASCADE,
  name             text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  length_tenths_in integer NOT NULL CHECK (length_tenths_in BETWEEN 1 AND 1200),
  width_tenths_in  integer NOT NULL CHECK (width_tenths_in BETWEEN 1 AND 1200),
  height_tenths_in integer NOT NULL CHECK (height_tenths_in BETWEEN 1 AND 1200),
  weight_oz        integer NOT NULL CHECK (weight_oz BETWEEN 1 AND 2400),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX shop_parcel_presets_shop_idx ON voxbazaar.shop_parcel_presets (shop_id);

-- Live rates offered at checkout. The id is sent to the client; the amount is only ever read back from here.
CREATE TABLE voxbazaar.shipping_rate_quotes (
  id                          text PRIMARY KEY CHECK (char_length(id) BETWEEN 4 AND 64),
  shop_id                     text NOT NULL REFERENCES voxbazaar.shops(id) ON DELETE CASCADE,
  context_hash                text NOT NULL CHECK (context_hash ~ '^[a-f0-9]{64}$'),
  shippo_shipment_id          text NOT NULL CHECK (shippo_shipment_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  shippo_rate_id              text NOT NULL CHECK (shippo_rate_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  carrier                     text NOT NULL CHECK (char_length(carrier) BETWEEN 1 AND 40),
  service_token               text NOT NULL CHECK (char_length(service_token) BETWEEN 1 AND 80),
  service_name                text NOT NULL CHECK (char_length(service_name) BETWEEN 1 AND 120),
  amount_cents                integer NOT NULL CHECK (amount_cents >= 0),
  currency                    text NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  estimated_days              integer CHECK (estimated_days IS NULL OR estimated_days BETWEEN 0 AND 60),
  expires_at                  timestamptz NOT NULL,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  consumed_by_vendor_order_id text UNIQUE REFERENCES voxbazaar.vendor_orders(id) ON DELETE RESTRICT,
  CHECK (expires_at > created_at)
);
CREATE INDEX shipping_rate_quotes_expiry_idx ON voxbazaar.shipping_rate_quotes (expires_at) WHERE consumed_by_vendor_order_id IS NULL;

-- ---------------------------------------------------------------------------------------------------------------
-- Vendor orders: how shipping was priced, and the label cost recovered from the payout.
ALTER TABLE voxbazaar.vendor_orders
  ADD COLUMN shipping_method text NOT NULL DEFAULT 'flat',
  ADD COLUMN shipping_rate_quote_id text REFERENCES voxbazaar.shipping_rate_quotes(id) ON DELETE RESTRICT,
  ADD COLUMN label_cost_cents integer NOT NULL DEFAULT 0;
ALTER TABLE voxbazaar.vendor_orders
  ADD CONSTRAINT vendor_orders_shipping_method_known CHECK (shipping_method IN ('flat', 'live')),
  ADD CONSTRAINT vendor_orders_live_rate_shape CHECK (
    (shipping_method = 'live') = (shipping_rate_quote_id IS NOT NULL) AND (shipping_method = 'flat' OR delivery = 'ship')),
  ADD CONSTRAINT vendor_orders_label_cost_within_payout CHECK (label_cost_cents >= 0 AND label_cost_cents <= payout_cents);

-- vb_app keeps its table-level INSERT on vendor_orders (0004). A new vendor order never starts with a label cost, and
-- a live-rate vendor order must consume a quote of its own shop with the same amount as its shipping.
CREATE FUNCTION voxbazaar.vendor_orders_guard_shipping()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, voxbazaar, pg_temp
AS $fn$
DECLARE
  q record;
BEGIN
  IF NEW.label_cost_cents <> 0 THEN
    RAISE EXCEPTION 'VBX_LABEL_COST_ON_INSERT: vendor order % cannot start with a label cost', NEW.id USING ERRCODE = '23514';
  END IF;
  IF NEW.shipping_rate_quote_id IS NOT NULL THEN
    SELECT r.shop_id, r.amount_cents, r.expires_at, r.consumed_by_vendor_order_id INTO q
      FROM voxbazaar.shipping_rate_quotes r WHERE r.id = NEW.shipping_rate_quote_id FOR UPDATE;
    IF q.shop_id IS DISTINCT FROM NEW.shop_id THEN
      RAISE EXCEPTION 'VBX_RATE_QUOTE_MISMATCH: quote % is not for shop %', NEW.shipping_rate_quote_id, NEW.shop_id USING ERRCODE = '23514';
    END IF;
    IF q.amount_cents IS DISTINCT FROM NEW.shipping_cents THEN
      RAISE EXCEPTION 'VBX_RATE_QUOTE_AMOUNT: vendor order % shipping does not match quote %', NEW.id, NEW.shipping_rate_quote_id USING ERRCODE = '23514';
    END IF;
    IF q.expires_at <= now() THEN
      RAISE EXCEPTION 'VBX_RATE_QUOTE_EXPIRED: quote % expired at %', NEW.shipping_rate_quote_id, q.expires_at USING ERRCODE = '23514';
    END IF;
    IF q.consumed_by_vendor_order_id IS NOT NULL THEN
      RAISE EXCEPTION 'VBX_RATE_QUOTE_USED: quote % was already used', NEW.shipping_rate_quote_id USING ERRCODE = '23505';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER vendor_orders_guard_shipping
  BEFORE INSERT ON voxbazaar.vendor_orders
  FOR EACH ROW EXECUTE FUNCTION voxbazaar.vendor_orders_guard_shipping();

-- Marks the quote used by the vendor order that was just inserted (same transaction, after the guard above).
CREATE FUNCTION voxbazaar.vendor_orders_consume_quote()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, voxbazaar, pg_temp
AS $fn$
BEGIN
  IF NEW.shipping_rate_quote_id IS NOT NULL THEN
    UPDATE voxbazaar.shipping_rate_quotes SET consumed_by_vendor_order_id = NEW.id WHERE id = NEW.shipping_rate_quote_id;
  END IF;
  RETURN NULL;
END
$fn$;
CREATE TRIGGER vendor_orders_consume_quote
  AFTER INSERT ON voxbazaar.vendor_orders
  FOR EACH ROW EXECUTE FUNCTION voxbazaar.vendor_orders_consume_quote();

-- ---------------------------------------------------------------------------------------------------------------
-- Shipments: one row per purchased label. A replacement label is a new row; at most one label that is not voided
-- per vendor order.
CREATE TABLE voxbazaar.shipments (
  id                     text PRIMARY KEY CHECK (char_length(id) BETWEEN 4 AND 64),
  vendor_order_id        text NOT NULL REFERENCES voxbazaar.vendor_orders(id) ON DELETE RESTRICT,
  shop_id                text NOT NULL REFERENCES voxbazaar.shops(id) ON DELETE RESTRICT,
  status                 text NOT NULL DEFAULT 'label_purchased' CHECK (status IN (
                           'label_purchased', 'in_transit', 'delivered', 'returned', 'failure', 'void_requested', 'voided')),
  status_source          text NOT NULL DEFAULT 'seller' CHECK (status_source IN ('seller', 'webhook', 'reconcile', 'admin')),
  carrier_status         text NOT NULL DEFAULT '' CHECK (char_length(carrier_status) <= 40),
  carrier                text NOT NULL CHECK (char_length(carrier) BETWEEN 1 AND 40),
  service_token          text NOT NULL CHECK (char_length(service_token) BETWEEN 1 AND 80),
  service_name           text NOT NULL DEFAULT '' CHECK (char_length(service_name) <= 120),
  tracking_number        text NOT NULL CHECK (tracking_number ~ '^[A-Za-z0-9-]{4,64}$'),
  tracking_url           text NOT NULL DEFAULT '' CHECK (tracking_url = '' OR (tracking_url LIKE 'https://%' AND char_length(tracking_url) <= 500)),
  shippo_transaction_id  text NOT NULL UNIQUE CHECK (shippo_transaction_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  shippo_rate_id         text NOT NULL CHECK (shippo_rate_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  label_cost_cents       integer NOT NULL CHECK (label_cost_cents >= 0),
  parcel                 jsonb NOT NULL CHECK (jsonb_typeof(parcel) = 'object' AND octet_length(parcel::text) <= 1000),
  purchased_by           text NOT NULL REFERENCES voxbazaar.users(id) ON DELETE RESTRICT,
  voided_at              timestamptz,
  last_tracking_check_at timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'voided') = (voided_at IS NOT NULL))
);
CREATE UNIQUE INDEX shipments_one_active_label_idx ON voxbazaar.shipments (vendor_order_id) WHERE status <> 'voided';
CREATE INDEX shipments_shop_idx ON voxbazaar.shipments (shop_id, created_at DESC);
CREATE INDEX shipments_tracking_work_idx ON voxbazaar.shipments (last_tracking_check_at NULLS FIRST)
  WHERE status IN ('label_purchased', 'in_transit', 'failure');

CREATE TABLE voxbazaar.shipment_status_history (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  shipment_id    text NOT NULL REFERENCES voxbazaar.shipments(id) ON DELETE RESTRICT,
  from_status    text,
  to_status      text NOT NULL,
  source         text NOT NULL,
  carrier_status text NOT NULL DEFAULT '',
  at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX shipment_status_history_shipment_idx ON voxbazaar.shipment_status_history (shipment_id, at);

-- Allowed shipment changes. Tracking may skip a step (a missed webhook), so a label can go straight to delivered.
CREATE FUNCTION voxbazaar.shipments_check_transition()
  RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, voxbazaar, pg_temp
AS $fn$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status AND (OLD.status, NEW.status) NOT IN (
      ('label_purchased', 'in_transit'), ('label_purchased', 'delivered'), ('label_purchased', 'failure'),
      ('label_purchased', 'returned'), ('label_purchased', 'void_requested'),
      ('in_transit', 'delivered'), ('in_transit', 'returned'), ('in_transit', 'failure'),
      ('failure', 'in_transit'), ('failure', 'delivered'), ('failure', 'returned'),
      ('void_requested', 'voided'), ('void_requested', 'label_purchased')) THEN
    RAISE EXCEPTION 'VBX_INVALID_TRANSITION: shipment % cannot move from % to %', OLD.id, OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;
  IF NEW.vendor_order_id IS DISTINCT FROM OLD.vendor_order_id OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
     OR NEW.label_cost_cents IS DISTINCT FROM OLD.label_cost_cents OR NEW.shippo_transaction_id IS DISTINCT FROM OLD.shippo_transaction_id THEN
    RAISE EXCEPTION 'VBX_SHIPMENT_IMMUTABLE: shipment % keeps its order, shop, cost and label', OLD.id USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$fn$;
CREATE TRIGGER shipments_check_transition
  BEFORE UPDATE ON voxbazaar.shipments
  FOR EACH ROW EXECUTE FUNCTION voxbazaar.shipments_check_transition();

CREATE FUNCTION voxbazaar.shipments_record_status()
  RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, voxbazaar, pg_temp
AS $fn$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NULL;
  END IF;
  INSERT INTO voxbazaar.shipment_status_history (shipment_id, from_status, to_status, source, carrier_status)
  VALUES (NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END, NEW.status, NEW.status_source, NEW.carrier_status);
  RETURN NULL;
END
$fn$;
CREATE TRIGGER shipments_record_status
  AFTER INSERT OR UPDATE OF status ON voxbazaar.shipments
  FOR EACH ROW EXECUTE FUNCTION voxbazaar.shipments_record_status();

-- Shippo webhook inbox: dedupe and audit only. No payload is stored (it can hold addresses); the processor re-fetches
-- the object from Shippo by object_id.
CREATE TABLE voxbazaar.shippo_webhook_events (
  id               text PRIMARY KEY CHECK (char_length(id) BETWEEN 4 AND 64),
  dedupe_key       text NOT NULL UNIQUE CHECK (dedupe_key ~ '^[a-f0-9]{64}$'),
  event_type       text NOT NULL CHECK (event_type ~ '^[a-z_.]{1,40}$'),
  object_id        text NOT NULL CHECK (char_length(object_id) BETWEEN 1 AND 100),
  authenticated_by text NOT NULL CHECK (authenticated_by IN ('url_token', 'url_token+hmac')),
  received_at      timestamptz NOT NULL DEFAULT now(),
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processed', 'ignored', 'failed')),
  attempts         integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  processed_at     timestamptz,
  outcome          text NOT NULL DEFAULT '' CHECK (char_length(outcome) <= 200),
  CHECK ((status IN ('processed', 'ignored')) = (processed_at IS NOT NULL))
);
CREATE INDEX shippo_webhook_events_work_idx ON voxbazaar.shippo_webhook_events (received_at) WHERE status IN ('pending', 'failed');

-- ---------------------------------------------------------------------------------------------------------------
-- Money functions. Each locks the vendor order first, so label purchase, void and the seller transfer serialize.

-- Records a purchased label and its cost, which the seller transfer will deduct. Idempotent on the Shippo transaction id: recording
-- the same label again (a lost response, reconciled by looking the transaction up) returns the existing shipment.
CREATE FUNCTION voxbazaar.record_label_purchase(
  p_vendor_order_id text, p_shop_id text, p_actor text, p_shipment_id text,
  p_carrier text, p_service_token text, p_service_name text, p_tracking_number text, p_tracking_url text,
  p_transaction_id text, p_rate_id text, p_label_cost_cents integer, p_parcel jsonb)
  RETURNS text LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, voxbazaar, pg_temp
AS $fn$
DECLARE
  vo record;
  owner_id text;
  existing record;
BEGIN
  SELECT v.id, v.order_id, v.shop_id, v.delivery, v.status, v.payout_cents, v.label_cost_cents INTO vo
    FROM voxbazaar.vendor_orders v WHERE v.id = p_vendor_order_id FOR UPDATE;
  IF NOT FOUND OR vo.shop_id IS DISTINCT FROM p_shop_id THEN
    RAISE EXCEPTION 'VBX_NOT_YOURS: vendor order % is not shop %''s', p_vendor_order_id, p_shop_id USING ERRCODE = '42501';
  END IF;
  SELECT s.owner_id INTO owner_id FROM voxbazaar.shops s WHERE s.id = p_shop_id;
  IF owner_id IS DISTINCT FROM p_actor THEN
    RAISE EXCEPTION 'VBX_NOT_YOURS: % does not own shop %', p_actor, p_shop_id USING ERRCODE = '42501';
  END IF;
  SELECT sh.id, sh.vendor_order_id INTO existing FROM voxbazaar.shipments sh WHERE sh.shippo_transaction_id = p_transaction_id;
  IF FOUND THEN
    IF existing.vendor_order_id IS DISTINCT FROM p_vendor_order_id THEN
      RAISE EXCEPTION 'VBX_LABEL_MISMATCH: label % belongs to another order', p_transaction_id USING ERRCODE = '23514';
    END IF;
    RETURN existing.id;
  END IF;
  IF vo.delivery <> 'ship' OR vo.status <> 'awaiting_shipment' THEN
    RAISE EXCEPTION 'VBX_ORDER_NOT_AWAITING_SHIPMENT: vendor order % is %', p_vendor_order_id, vo.status USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM voxbazaar.orders o WHERE o.id = vo.order_id AND o.payment->>'status' = 'paid') THEN
    RAISE EXCEPTION 'VBX_PAYMENT_NOT_CONFIRMED: order % is not paid', vo.order_id USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM voxbazaar.seller_transfer_operations t WHERE t.vendor_order_id = p_vendor_order_id) THEN
    RAISE EXCEPTION 'VBX_TRANSFER_EXISTS: vendor order % already has a seller transfer', p_vendor_order_id USING ERRCODE = '23514';
  END IF;
  IF p_label_cost_cents IS NULL OR p_label_cost_cents < 0 OR p_label_cost_cents > vo.payout_cents - vo.label_cost_cents THEN
    RAISE EXCEPTION 'VBX_LABEL_EXCEEDS_PAYOUT: a label of % cents is more than the payout of vendor order %', p_label_cost_cents, p_vendor_order_id
      USING ERRCODE = '23514';
  END IF;
  INSERT INTO voxbazaar.shipments (id, vendor_order_id, shop_id, carrier, service_token, service_name, tracking_number,
      tracking_url, shippo_transaction_id, shippo_rate_id, label_cost_cents, parcel, purchased_by)
    VALUES (p_shipment_id, p_vendor_order_id, p_shop_id, p_carrier, p_service_token, coalesce(p_service_name, ''), p_tracking_number,
      coalesce(p_tracking_url, ''), p_transaction_id, p_rate_id, p_label_cost_cents, p_parcel, p_actor);
  UPDATE voxbazaar.vendor_orders
     SET label_cost_cents = label_cost_cents + p_label_cost_cents,
         carrier = left(p_carrier, 40), tracking = p_tracking_number
   WHERE id = p_vendor_order_id;
  RETURN p_shipment_id;
END
$fn$;

-- A seller asks to void an unused label. Refused once a seller transfer exists. Returns the new status.
CREATE FUNCTION voxbazaar.request_label_void(p_shipment_id text, p_shop_id text, p_actor text)
  RETURNS text LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, voxbazaar, pg_temp
AS $fn$
DECLARE
  sh record;
  owner_id text;
BEGIN
  SELECT s.id, s.vendor_order_id, s.shop_id, s.status INTO sh FROM voxbazaar.shipments s WHERE s.id = p_shipment_id;
  IF NOT FOUND OR sh.shop_id IS DISTINCT FROM p_shop_id THEN
    RAISE EXCEPTION 'VBX_NOT_YOURS: shipment % is not shop %''s', p_shipment_id, p_shop_id USING ERRCODE = '42501';
  END IF;
  SELECT o.owner_id INTO owner_id FROM voxbazaar.shops o WHERE o.id = p_shop_id;
  IF owner_id IS DISTINCT FROM p_actor THEN
    RAISE EXCEPTION 'VBX_NOT_YOURS: % does not own shop %', p_actor, p_shop_id USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM voxbazaar.vendor_orders v WHERE v.id = sh.vendor_order_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM voxbazaar.seller_transfer_operations t WHERE t.vendor_order_id = sh.vendor_order_id) THEN
    RAISE EXCEPTION 'VBX_TRANSFER_EXISTS: vendor order % already has a seller transfer', sh.vendor_order_id USING ERRCODE = '23514';
  END IF;
  UPDATE voxbazaar.shipments SET status = 'void_requested', status_source = 'seller' WHERE id = p_shipment_id AND status = 'label_purchased';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VBX_LABEL_NOT_VOIDABLE: shipment % is %', p_shipment_id, sh.status USING ERRCODE = '23514';
  END IF;
  RETURN 'void_requested';
END
$fn$;

-- Applies Shippo's answer to a void request. Refunded: the label is voided and its cost no longer comes off the
-- seller transfer (refused if a seller transfer appeared meanwhile; staff then decide). Refused by Shippo: back to label_purchased.
CREATE FUNCTION voxbazaar.settle_label_void(p_shipment_id text, p_refunded boolean, p_source text)
  RETURNS text LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, voxbazaar, pg_temp
AS $fn$
DECLARE
  sh record;
BEGIN
  SELECT s.id, s.vendor_order_id, s.status, s.label_cost_cents, s.tracking_number INTO sh FROM voxbazaar.shipments s WHERE s.id = p_shipment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VBX_SHIPMENT_NOT_FOUND: %', p_shipment_id USING ERRCODE = 'P0002';
  END IF;
  PERFORM 1 FROM voxbazaar.vendor_orders v WHERE v.id = sh.vendor_order_id FOR UPDATE;
  IF sh.status <> 'void_requested' THEN
    RAISE EXCEPTION 'VBX_LABEL_NOT_VOIDABLE: shipment % is %', p_shipment_id, sh.status USING ERRCODE = '23514';
  END IF;
  IF NOT p_refunded THEN
    UPDATE voxbazaar.shipments SET status = 'label_purchased', status_source = p_source WHERE id = p_shipment_id;
    RETURN 'label_purchased';
  END IF;
  IF EXISTS (SELECT 1 FROM voxbazaar.seller_transfer_operations t WHERE t.vendor_order_id = sh.vendor_order_id) THEN
    RAISE EXCEPTION 'VBX_TRANSFER_EXISTS: vendor order % already has a seller transfer', sh.vendor_order_id USING ERRCODE = '23514';
  END IF;
  UPDATE voxbazaar.shipments SET status = 'voided', status_source = p_source, voided_at = now() WHERE id = p_shipment_id;
  UPDATE voxbazaar.vendor_orders
     SET label_cost_cents = label_cost_cents - sh.label_cost_cents,
         carrier = CASE WHEN tracking = sh.tracking_number THEN '' ELSE carrier END,
         tracking = CASE WHEN tracking = sh.tracking_number THEN '' ELSE tracking END
   WHERE id = sh.vendor_order_id;
  RETURN 'voided';
END
$fn$;

-- Applies a tracking status re-fetched from Shippo. The first movement ships an awaiting vendor order; delivered
-- delivers it (the API then queues the seller transfer through its existing path). Unchanged status: no-op.
CREATE FUNCTION voxbazaar.apply_tracking_status(p_shipment_id text, p_status text, p_carrier_status text, p_source text)
  RETURNS text LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, voxbazaar, pg_temp
AS $fn$
DECLARE
  sh record;
  vo record;
  stamp text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
BEGIN
  IF p_status NOT IN ('in_transit', 'delivered', 'returned', 'failure') THEN
    RAISE EXCEPTION 'VBX_TRACKING_STATUS: % is not a tracking status', p_status USING ERRCODE = '22023';
  END IF;
  SELECT s.id, s.vendor_order_id, s.status INTO sh FROM voxbazaar.shipments s WHERE s.id = p_shipment_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VBX_SHIPMENT_NOT_FOUND: %', p_shipment_id USING ERRCODE = 'P0002';
  END IF;
  SELECT v.id, v.status, v.history INTO vo FROM voxbazaar.vendor_orders v WHERE v.id = sh.vendor_order_id FOR UPDATE;
  IF sh.status = p_status OR sh.status IN ('void_requested', 'voided') THEN
    UPDATE voxbazaar.shipments SET last_tracking_check_at = now() WHERE id = p_shipment_id;
    RETURN sh.status;
  END IF;
  UPDATE voxbazaar.shipments
     SET status = p_status, status_source = p_source, carrier_status = left(coalesce(p_carrier_status, ''), 40), last_tracking_check_at = now()
   WHERE id = p_shipment_id;
  IF p_status IN ('in_transit', 'delivered') AND vo.status = 'awaiting_shipment' THEN
    vo.history := vo.history || jsonb_build_array(jsonb_build_object('status', 'shipped', 'at', stamp));
    UPDATE voxbazaar.vendor_orders SET status = 'shipped', history = vo.history WHERE id = vo.id;
    vo.status := 'shipped';
  END IF;
  IF p_status = 'delivered' AND vo.status = 'shipped' THEN
    UPDATE voxbazaar.vendor_orders SET status = 'delivered',
           history = vo.history || jsonb_build_array(jsonb_build_object('status', 'delivered', 'at', stamp))
     WHERE id = vo.id;
  END IF;
  RETURN p_status;
END
$fn$;

-- ---------------------------------------------------------------------------------------------------------------
-- Privileges. vb_app reads everything it needs, writes the private seller data for the owning shop (the API filters),
-- and changes money and shipment status only through the functions above.
REVOKE ALL ON TABLE voxbazaar.shop_addresses, voxbazaar.shop_parcel_presets, voxbazaar.shipping_rate_quotes,
  voxbazaar.shipments, voxbazaar.shipment_status_history, voxbazaar.shippo_webhook_events FROM PUBLIC, vb_app;
REVOKE ALL ON SEQUENCE voxbazaar.shipment_status_history_id_seq FROM PUBLIC, vb_app;
GRANT SELECT, DELETE ON TABLE voxbazaar.shop_addresses TO vb_app;
GRANT INSERT (id, shop_id, kind, name, line1, line2, city, state, zip, phone, is_home_address, home_ack_at, shippo_address_id, validated_at)
  ON voxbazaar.shop_addresses TO vb_app;
GRANT UPDATE (name, line1, line2, city, state, zip, phone, is_home_address, home_ack_at, shippo_address_id, validated_at, updated_at)
  ON voxbazaar.shop_addresses TO vb_app;
GRANT SELECT, DELETE ON TABLE voxbazaar.shop_parcel_presets TO vb_app;
GRANT INSERT (id, shop_id, name, length_tenths_in, width_tenths_in, height_tenths_in, weight_oz) ON voxbazaar.shop_parcel_presets TO vb_app;
GRANT UPDATE (name, length_tenths_in, width_tenths_in, height_tenths_in, weight_oz) ON voxbazaar.shop_parcel_presets TO vb_app;
GRANT SELECT ON TABLE voxbazaar.shipping_rate_quotes TO vb_app;
GRANT INSERT (id, shop_id, context_hash, shippo_shipment_id, shippo_rate_id, carrier, service_token, service_name, amount_cents,
  estimated_days, expires_at) ON voxbazaar.shipping_rate_quotes TO vb_app;
GRANT SELECT ON TABLE voxbazaar.shipments, voxbazaar.shipment_status_history TO vb_app;
GRANT UPDATE (last_tracking_check_at) ON voxbazaar.shipments TO vb_app;
GRANT SELECT ON TABLE voxbazaar.shippo_webhook_events TO vb_app;
GRANT INSERT (id, dedupe_key, event_type, object_id, authenticated_by) ON voxbazaar.shippo_webhook_events TO vb_app;
GRANT UPDATE (status, attempts, processed_at, outcome) ON voxbazaar.shippo_webhook_events TO vb_app;

REVOKE EXECUTE ON FUNCTION voxbazaar.vendor_orders_guard_shipping() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION voxbazaar.vendor_orders_consume_quote() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION voxbazaar.shipments_check_transition() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION voxbazaar.shipments_record_status() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION voxbazaar.record_label_purchase(text, text, text, text, text, text, text, text, text, text, text, integer, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION voxbazaar.request_label_void(text, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION voxbazaar.settle_label_void(text, boolean, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION voxbazaar.apply_tracking_status(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION voxbazaar.record_label_purchase(text, text, text, text, text, text, text, text, text, text, text, integer, jsonb) TO vb_app;
GRANT EXECUTE ON FUNCTION voxbazaar.request_label_void(text, text, text) TO vb_app;
GRANT EXECUTE ON FUNCTION voxbazaar.settle_label_void(text, boolean, text) TO vb_app;
GRANT EXECUTE ON FUNCTION voxbazaar.apply_tracking_status(text, text, text, text) TO vb_app;
