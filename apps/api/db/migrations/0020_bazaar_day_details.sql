-- 0020 Bazaar Day description and cancel reason (Product Audit backlog item 3). Two columns on bazaar_events that the
-- web contract has carried since #130 (`description`, `cancelReason`); until now the API returned '' and null and kept
-- the cancel reason only in the audit log.
-- description: shown on the public Bazaar Day page. Plain text, at most 1000 characters, '' when not set.
-- cancel_reason: why Marketplace Admin cancelled the day. Staff-facing (the API returns it only on admin routes). It is
-- written in the same UPDATE that moves the status to cancelled (the 0015 guard refuses any later change of a cancelled
-- day), so it can only be set on a cancelled row. Days cancelled before 0020 keep NULL; their reason stays in the audit log.
-- vb_app gets column grants for exactly these two columns, like the other bazaar_events columns (0015). RLS, the guard
-- trigger and the status history are unchanged. Additive only: existing rows get '' and NULL.

ALTER TABLE voxbazaar.bazaar_events
  ADD COLUMN description text NOT NULL DEFAULT '',
  ADD COLUMN cancel_reason text,
  ADD CONSTRAINT bazaar_events_description_len CHECK (char_length(description) <= 1000),
  ADD CONSTRAINT bazaar_events_cancel_reason_valid CHECK (
    cancel_reason IS NULL
    OR (status = 'cancelled' AND btrim(cancel_reason) <> '' AND char_length(cancel_reason) <= 500)
  );

GRANT INSERT (description) ON voxbazaar.bazaar_events TO vb_app;
GRANT UPDATE (description, cancel_reason) ON voxbazaar.bazaar_events TO vb_app;
