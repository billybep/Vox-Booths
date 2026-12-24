-- 0026 Connect operation clearances: clear a seller payout setup that Stripe refused, from Marketplace Admin.
-- A shop has one Connect journal row (connect_account_operations, migration 0012). When Stripe refuses the account request
-- with a 4xx answer (for example HTTP 400 on 2026-12-24, when Stripe refused Accounts v1), the row stops in review and the
-- seller cannot start payout setup again. Until now only the database owner could clear it, by hand.
--
-- A refused request created nothing at Stripe: Stripe saves no idempotent result for a request that failed validation or
-- was not allowed, so there is no account to find. rearm_connect_operation() keeps the old row as a clearance record and
-- turns the journal row into a fresh, never-sent request with a new key, so the seller can start again. Nothing is deleted.
--
-- Only rows that are safe to clear are cleared, checked again here under lock:
--   * the row waits for review after its one and only request, which Stripe answered with HTTP 400, 401, 403 or 404 (never
--     409, 429 or 5xx, never a timeout or an unknown outcome, never after an earlier attempt), no account id was ever seen
--     (linked or candidate), and no request holds the row;
--   * the shop has no Stripe account bound (payout_accounts.stripe_account_id is null).
-- The API also reads the connected accounts at Stripe first and clears only when none carries this shop's key or id.
--
-- The 0012 trigger keeps the request identity immutable. It now allows exactly one change of identity: the re-arm made by
-- rearm_connect_operation() in the same transaction as its clearance record. vb_app still has no UPDATE on the identity
-- columns and no table-wide UPDATE, DELETE or TRUNCATE (connect-store.ts ready() checks this).
--
-- vb_app reads clearances and may call rearm_connect_operation(); it cannot write clearances directly. Row level security
-- stays off, as in 0012. No grants to PUBLIC.
CREATE TABLE voxbazaar.connect_operation_clearances (
  old_operation_key text PRIMARY KEY CHECK (old_operation_key ~ '^vb-connect-test-[a-f0-9-]{36}-account-v1$'),
  new_operation_key text NOT NULL UNIQUE CHECK (new_operation_key ~ '^vb-connect-test-[a-f0-9-]{36}-account-v1$'),
  shop_id text NOT NULL REFERENCES voxbazaar.payout_accounts(shop_id),
  old_platform_account_id text NOT NULL,
  old_api_version text NOT NULL,
  old_request_parameters jsonb NOT NULL,
  old_request_sha256 text NOT NULL,
  old_state text NOT NULL,
  old_attempt_count integer NOT NULL,
  old_first_attempt_at timestamptz,
  old_first_dispatch_at timestamptz,
  old_dispatch_state text NOT NULL,
  old_last_error_code text,
  old_last_request_outcome text,
  old_provider_http_status integer,
  old_provider_error_type text,
  old_provider_error_code text,
  old_provider_error_param text,
  old_provider_error_message text,
  old_provider_request_id text,
  old_created_at timestamptz NOT NULL,
  old_updated_at timestamptz NOT NULL,
  cleared_by text NOT NULL CHECK (cleared_by ~ '^[A-Za-z0-9_:-]{1,80}$'),
  reason text CHECK (char_length(reason) BETWEEN 1 AND 300),
  cleared_at timestamptz NOT NULL DEFAULT now(),
  CHECK (new_operation_key <> old_operation_key)
);
CREATE INDEX connect_operation_clearances_shop ON voxbazaar.connect_operation_clearances (shop_id, cleared_at);

-- Same checks as 0012, plus the one allowed re-arm (identity change) when its clearance record was written in this
-- transaction (cleared_at = now(), the transaction start time) for exactly this old and new key.
CREATE OR REPLACE FUNCTION voxbazaar.protect_connect_operation() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, voxbazaar, pg_temp
AS $fn$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.state<>'prepared' OR NEW.attempt_count<>0 OR NEW.linked_account_id IS NOT NULL OR NEW.dispatch_state<>'never_dispatched' OR NEW.first_dispatch_at IS NOT NULL THEN
   RAISE EXCEPTION 'Connect operations must start prepared' USING ERRCODE='23514';
  END IF;
 ELSE
  IF NEW.operation_key IS DISTINCT FROM OLD.operation_key THEN
   IF NEW.shop_id IS DISTINCT FROM OLD.shop_id OR OLD.state<>'needs_reconciliation' OR OLD.linked_account_id IS NOT NULL OR OLD.claim_token IS NOT NULL
    OR NEW.state<>'prepared' OR NEW.attempt_count<>0 OR NEW.first_attempt_at IS NOT NULL OR NEW.first_dispatch_at IS NOT NULL
    OR NEW.dispatch_state<>'never_dispatched' OR NEW.linked_account_id IS NOT NULL OR NEW.candidate_account_id IS NOT NULL
    OR NEW.claim_token IS NOT NULL OR NEW.lease_expires_at IS NOT NULL
    OR NOT EXISTS (SELECT 1 FROM voxbazaar.connect_operation_clearances c WHERE c.shop_id=OLD.shop_id
      AND c.old_operation_key=OLD.operation_key AND c.new_operation_key=NEW.operation_key AND c.cleared_at=now()) THEN
    RAISE EXCEPTION 'Connect operation identity or terminal state is immutable' USING ERRCODE='23514';
   END IF;
   RETURN NEW;
  END IF;
  IF OLD.dispatch_state='never_dispatched' AND NEW.dispatch_state='possible' THEN
   IF OLD.state<>'in_flight' OR NEW.state<>'in_flight' OR OLD.claim_token IS DISTINCT FROM NEW.claim_token OR OLD.lease_expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'Connect dispatch requires an active fenced claim' USING ERRCODE='23514';
   END IF;
   NEW.first_dispatch_at:=clock_timestamp();
  END IF;
  IF ROW(NEW.shop_id,NEW.operation_key,NEW.platform_account_id,NEW.api_version,NEW.request_parameters,NEW.request_sha256,NEW.created_at)
    IS DISTINCT FROM ROW(OLD.shop_id,OLD.operation_key,OLD.platform_account_id,OLD.api_version,OLD.request_parameters,OLD.request_sha256,OLD.created_at)
   OR (OLD.first_attempt_at IS NOT NULL AND NEW.first_attempt_at IS DISTINCT FROM OLD.first_attempt_at)
   OR (OLD.first_dispatch_at IS NOT NULL AND NEW.first_dispatch_at IS DISTINCT FROM OLD.first_dispatch_at)
   OR (OLD.dispatch_state<>'never_dispatched' AND NEW.dispatch_state IS DISTINCT FROM OLD.dispatch_state)
   OR (OLD.retry_policy='review' AND NEW.retry_policy<>'review')
   OR NEW.attempt_count<OLD.attempt_count
   OR (OLD.linked_account_id IS NOT NULL AND NEW.linked_account_id IS DISTINCT FROM OLD.linked_account_id)
   OR (OLD.state IN ('linked','rejected') AND NEW.state<>OLD.state)
   OR (NEW.state='prepared' AND OLD.state<>'prepared') THEN
   RAISE EXCEPTION 'Connect operation identity or terminal state is immutable' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END
$fn$;

-- Clears one refused setup. Returns false, changing nothing, when the row is not (or no longer) safe to clear or its key is
-- not the one the caller read. The new request (key, platform, API version, parameters and their hash) is built by the API
-- exactly as for a first setup; the 0012 CHECKs tie the parameters' metadata to the shop and the new key.
-- Lock order as in connect-store.ts: shop (share), payout account, journal row.
CREATE FUNCTION voxbazaar.rearm_connect_operation(p_shop_id text, p_expected_key text, p_new_key text, p_platform_account_id text,
  p_api_version text, p_request_parameters jsonb, p_request_sha256 text, p_cleared_by text, p_reason text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, voxbazaar, pg_temp
AS $fn$
DECLARE
 op voxbazaar.connect_account_operations%ROWTYPE;
 bound text;
BEGIN
 PERFORM 1 FROM voxbazaar.shops WHERE id=p_shop_id FOR SHARE;
 SELECT stripe_account_id INTO bound FROM voxbazaar.payout_accounts WHERE shop_id=p_shop_id FOR UPDATE;
 IF NOT FOUND OR bound IS NOT NULL THEN
  RETURN false;
 END IF;
 SELECT * INTO op FROM voxbazaar.connect_account_operations WHERE shop_id=p_shop_id FOR UPDATE;
 IF NOT FOUND OR op.operation_key<>p_expected_key OR p_new_key=p_expected_key OR op.state<>'needs_reconciliation'
  OR op.retry_policy<>'review' OR op.attempt_count<>1 OR op.last_request_outcome IS DISTINCT FROM 'response'
  OR op.provider_http_status IS NULL OR op.provider_http_status NOT IN (400,401,403,404)
  OR op.linked_account_id IS NOT NULL OR op.candidate_account_id IS NOT NULL OR op.claim_token IS NOT NULL THEN
  RETURN false;
 END IF;
 INSERT INTO voxbazaar.connect_operation_clearances (old_operation_key, new_operation_key, shop_id, old_platform_account_id,
   old_api_version, old_request_parameters, old_request_sha256, old_state, old_attempt_count, old_first_attempt_at,
   old_first_dispatch_at, old_dispatch_state, old_last_error_code, old_last_request_outcome, old_provider_http_status,
   old_provider_error_type, old_provider_error_code, old_provider_error_param, old_provider_error_message, old_provider_request_id,
   old_created_at, old_updated_at, cleared_by, reason)
 VALUES (op.operation_key, p_new_key, op.shop_id, op.platform_account_id, op.api_version, op.request_parameters, op.request_sha256,
   op.state, op.attempt_count, op.first_attempt_at, op.first_dispatch_at, op.dispatch_state, op.last_error_code,
   op.last_request_outcome, op.provider_http_status, op.provider_error_type, op.provider_error_code, op.provider_error_param,
   op.provider_error_message, op.provider_request_id, op.created_at, op.updated_at, p_cleared_by, p_reason);
 UPDATE voxbazaar.connect_account_operations SET operation_key=p_new_key, platform_account_id=p_platform_account_id,
   api_version=p_api_version, request_parameters=p_request_parameters, request_sha256=p_request_sha256, state='prepared',
   attempt_count=0, first_attempt_at=NULL, first_dispatch_at=NULL, dispatch_state='never_dispatched', lease_expires_at=NULL,
   claim_token=NULL, candidate_account_id=NULL, last_error_code=NULL, response_sha256=NULL, last_request_outcome=NULL,
   retry_policy='replay', provider_http_status=NULL, next_attempt_at=NULL, provider_error_type=NULL, provider_error_code=NULL,
   provider_error_param=NULL, provider_error_message=NULL, provider_request_id=NULL, created_at=clock_timestamp(),
   updated_at=clock_timestamp()
 WHERE shop_id=p_shop_id;
 RETURN true;
END
$fn$;

REVOKE ALL ON voxbazaar.connect_operation_clearances FROM PUBLIC;
GRANT SELECT ON voxbazaar.connect_operation_clearances TO vb_app;
REVOKE ALL ON FUNCTION voxbazaar.rearm_connect_operation(text, text, text, text, text, jsonb, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION voxbazaar.rearm_connect_operation(text, text, text, text, text, jsonb, text, text, text) TO vb_app;
