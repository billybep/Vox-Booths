-- 0025 Connect provider errors: what Stripe said when it refused a seller's payout setup.
-- When Stripe answers a Connect account request with an error, the API keeps Stripe's own error type, code, parameter,
-- message and request id on the shop's journal row (connect_account_operations, migration 0012). Marketplace Admin then
-- shows why a setup stopped and links the request in Stripe's logs. Until now only an internal code and the HTTP status
-- were kept, and the cause had to be looked up in the Stripe Dashboard (as on 2026-12-24, when Stripe refused Accounts v1).
--
-- The message is Stripe's text, cut to 500 characters by the API, with control characters and anything shaped like a key
-- removed (Stripe masks keys in its messages too). These columns are evidence only: nothing reads them to decide whether
-- a request is sent or retried, and they are not part of the request identity that the 0012 trigger protects.
--
-- Additive: no existing column changes. An API without this code keeps working; the API writes these columns only after
-- it sees them and its UPDATE privilege on them. Row level security stays off, as in 0012. No grants to PUBLIC.
ALTER TABLE voxbazaar.connect_account_operations
  ADD COLUMN provider_error_type text CHECK (provider_error_type ~ '^[a-z_]{1,40}$'),
  ADD COLUMN provider_error_code text CHECK (provider_error_code ~ '^[a-z0-9_.]{1,80}$'),
  ADD COLUMN provider_error_param text CHECK (provider_error_param ~ '^[][A-Za-z0-9_.]{1,120}$'),
  ADD COLUMN provider_error_message text CHECK (char_length(provider_error_message) BETWEEN 1 AND 500),
  ADD COLUMN provider_request_id text CHECK (provider_request_id ~ '^req_[A-Za-z0-9_]{1,80}$');

GRANT UPDATE (provider_error_type, provider_error_code, provider_error_param, provider_error_message, provider_request_id)
  ON voxbazaar.connect_account_operations TO vb_app;
