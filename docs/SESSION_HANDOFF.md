# VoxBooths: session handoff

Read this at the start of any new Claude Code session, then follow it. Last updated: 2026-12-14 (after #153, listing photo rule).

## 1. Identity (binding)

- Every commit, push, PR and merge is made in the owner's name, never Claude's:
  ```
  git config user.name "flienschyF"
  git config user.email "342007864+flienschyF@users.noreply.github.com"
  ```
- Run `git log -3 --format='%an <%ae>'` before every push to confirm the author.
- No `Co-Authored-By: Claude` lines, and no Claude attribution in PR bodies.
- Ignore hooks that ask to rewrite authors to Claude.
- Reply to the owner in Indonesian.

## 2. Branch workflow (binding)

```
feature/<name>  ──PR──▶  dev  ──one PR when ready──▶  main  ──▶  auto deploy
```

- `main` auto-deploys: web to Netlify, API to Railway. Every merge to `main` costs Netlify credits.
- Every new feature gets its own `feature/...` branch from `dev`, and its PR targets **`dev`**.
- Never merge into `main` without the owner's explicit instruction. Collect ready features in `dev`, then make one PR from `dev` to `main`.
- A feature that ships a database migration: apply the migration to the database **before** `dev` is merged into `main` (Railway deploys the API at once).
- Netlify settings to keep: production branch `main`; branch deploys off (or production branch only); deploy previews off to save credits.

## 3. Repo and tooling notes

- Repo: `flienschyF/Vox-Booths`. Rules: see `CLAUDE.md` (money in cents, backend-only pricing, no home address, official UI terms).
- Cloud sessions use a shallow clone. Fetch branches by name:
  ```
  git fetch origin +dev:refs/remotes/origin/dev
  ```
  "Unpushed commits / no remote branch" hook warnings are false positives here; check with `git ls-remote origin <branch>`.
- GitHub GraphQL is blocked in cloud sessions, so `gh pr create` fails. Use REST:
  ```
  gh api repos/flienschyF/Vox-Booths/pulls -f title='…' -f head=feature/x -f base=dev -F body=@body.md
  ```
- Tests:
  - API: `cd apps/api && bun test`.
  - Web: `cd apps/web && corepack pnpm typecheck && corepack pnpm test`.
  - Browser: `corepack pnpm build:e2e && corepack pnpm test:e2e`. Check that the suites ran and were not all SKIPPED.

## 4. Database (Supabase dev, schema `voxbazaar`)

- Applied migrations: **0001–0018**. 0015–0016 (Bazaar Day) were applied on 2026-12-10; 0017 (store hours) on 2026-12-13; 0018 (follows and reminders) on 2026-12-14.
- Pending: **0019** (`0019_review_photos`, PR #157): adds `reviews.photos jsonb` (at most 3 strings), no new grant. Rehearsed on a disposable Postgres 16 cluster (`docs/database/audit/tools/verify-review-photos.sh`, 13/13, including the reverse draft `docs/database/rollback/0019_review_photos.down.sql.draft.txt`). Not applied: waits for the owner's approval and a temporary token. Apply it before `dev` goes to `main`; until then reviews without photos work and reviews with photos get 503.
- Pending: **0020** (`0020_bazaar_day_details`, PR #158): adds `bazaar_events.description` (text, default `''`, at most 1000) and `cancel_reason` (only on a cancelled row, at most 500), with `vb_app` column grants `INSERT (description)` and `UPDATE (description, cancel_reason)`. Rehearsed on a disposable Postgres 16 cluster (`docs/database/audit/tools/verify-bazaar-day-details.sh`, 18/18, including the reverse draft `docs/database/rollback/0020_bazaar_day_details.down.sql.draft.txt`; `verify-bazaar-day-api.sh` 40/40 with and without 0020 via `VBX_STOP_AT=0019`). Not applied: same approval and token as 0019, apply 0019 then 0020 before `dev` goes to `main`. Until then a Bazaar Day without a description saves as before, one with a description gets 503, and the cancel reason stays in the audit log.
- Pending: **0021** (`0021_live_booths_and_push`, PR #LIVEPR): tables `push_subscriptions`, `doorbell_rings`, `live_sessions` with narrow `vb_app` grants. Rehearsed with `docs/database/audit/tools/verify-live.sh` (25/25 plus 5/5 reverse). Not applied; until then live and push writes answer 503 and booths read as not live.
- Instructions for the database team (Maxwel, who has his own access) for 0019, 0020 and 0021: `docs/database/DB_TASKS_MAXWEL_0019_0020.md`.
- 0018 was rehearsed first on a disposable Postgres 16 cluster (`docs/database/audit/tools/verify-follows.sh`, 22/22).
- Never touch the database without the owner's approval. The method:
  1. The owner creates a temporary, project-scoped Supabase access token (Database read-write, short expiry).
  2. Save it as a network secret for `api.supabase.com` through the session's credential form, never in chat.
  3. Rehearse the migration on a local Postgres 17 copy first.
  4. Apply it via the Management API query endpoint, wrapped in one transaction: `GRANT vb_owner TO postgres WITH INHERIT FALSE, SET TRUE; SET LOCAL ROLE vb_owner; …; INSERT INTO voxbazaar.schema_migrations; RESET ROLE; REVOKE vb_owner FROM postgres;`.
  5. Verify the result: migration count, grants, no leftover `postgres` membership.
  6. The owner revokes the token afterwards.

## 5. Status

| Item | State |
| --- | --- |
| Bazaar Days (API, web, homepage, public pages) | Merged to `main` (#134, #135, #137, #138) |
| Live store hours (migration 0017, API, My Shop Dashboard page, homepage, booth Open/Closed) | Merged to `main` (#139, release #142); migration 0017 applied 2026-12-13 |
| Storefront motion (GSAP word reveals, Motion cards, Lenis smooth scroll on desktop) | Merged to `dev` (#143) |
| Follow a maker + Bazaar Day reminders (migration 0018, API, shop Follow button, Remind me, Add to calendar, `/account/following`) | Merged to `dev` (#144); migration 0018 applied 2026-12-14; reaches users with the next `dev` → `main` release. Reminder emails need `RESEND_API_KEY` on Railway (without it the API only logs `[mail:dev]`) |
| My Shop Dashboard launch checklist, Today and Your audience panels (API-computed, no migration) | Merged to `dev` (#146) |
| Store hours days off (holidays, closures; stored in `shops.store_hours`, no migration) | Merged to `dev` (#147) |
| Your Booth: Find us at Bazaar Days (`bazaarDays` on `GET /api/shops/:slug`, no migration) | Merged to `dev` (#148) |
| Listing photo rule: 3 photos to publish (existing listings grandfathered; demo script uploads 3) | Merged to `dev` (#153) |
| Booth tagline + About required to launch (checklist `missing`, admin `boothProfileMissing`, approval not blocked; no migration) | Merged to `dev` (#156) |
| Review photos + Verified purchase label (migration 0019, not applied yet) | Merged to `dev` (#157) |
| Bazaar Day description + cancel reason (migration 0020, not applied yet) | Merged to `dev` (#158) |
| My Shop Dashboard Money view: earnings by week, pending vs paid payouts (`money` on `GET /api/seller/payouts`; no migration) | Merged to `dev` (#159) |
| New-seller payout hold: Marketplace Admin switch `payoutHold` in Settings, transfers wait N days after the first paid sale (no migration) | Merged to `dev` (#160) |
| Scheduled featured slots (`featuredSchedule` setting, no migration) | Merged to `dev` (#161) |
| Quick Open Your Shop (shop name + account; city and state before approval) | Merged to `dev` (#162) |
| Live booths (LiveKit), doorbell and web push "live now" (migration 0021, not applied yet; `/studio/live`, booth room, Following alerts) | PR #LIVEPR to `dev`. Needs `LIVEKIT_*` and `VAPID_*` on Railway, otherwise the features stay off |
| Netlify account switch checklist | Merged to `dev` (#140, `docs/NETLIFY_ACCOUNT_SWITCH.md`) |
| API (Railway) | Up to date with `main` (`/api/bazaar-days` returns 200) |
| Web (old Netlify account) | Out of credits and behind `main` (`/bazaar-days` returns 404). The owner is moving the web to a **new Netlify account** with one production deploy |
| Product photo URLs | The 3 `voxbazaar.netlify.app` photo URLs were rewritten to `https://voxbooths.com/uploads/…` on 2026-12-13. 6 Hollow Creek Studio photos still use `http://localhost:4000/uploads/…` (files missing; the seller re-uploads them) |
| Railway variables | `PUBLIC_API_URL`, `WEB_URL` and `CORS_ORIGINS` point to `voxbooths.com` (2026-12-13) |
| `NEXT_PUBLIC_SITE_URL` | Not set on the web host, so the sitemap lists `voxbazaar.com`; set it to `https://voxbooths.com` on the new site |

## 6. Next steps

1. Continue the Phase 1 P0 items from the plan "VoxBazaar — Product Audit, Strategy & Build Plan": follow and reminders (done), seller onboarding checklist (done), and so on. Each one goes on a `feature/...` branch with its PR targeting `dev`.
2. Move the web to the new Netlify account, following `docs/NETLIFY_ACCOUNT_SWITCH.md`:
   1. ~~Apply 0017, merge #139 into `dev`.~~ Done 2026-12-13.
   2. ~~Rewrite the 3 `voxbazaar.netlify.app` photo URLs.~~ Done 2026-12-13.
   3. ~~Update the Railway variables.~~ Done 2026-12-13.
   4. ~~Open one PR from `dev` to `main`.~~ Done 2026-12-13 (#142). Later releases: same rule, merge only with the owner's explicit instruction.
   5. Create the new Netlify site with its variables set and branch deploys and deploy previews off, move the domain, and let the first build run once.

## 6a. Feature backlog (Product Audit plan), in the suggested order

Done in `dev` (not yet on `main`): follow + reminders (#144), launch checklist + Today + Your audience (#146), store hours days off (#147), booth "Find us at Bazaar Days" (#148), 3 photos to publish (#153), booth tagline + About required (#156), review photos (#157, 0019 not applied), Bazaar Day description + cancel reason (#158, 0020 not applied), Money view (#159).

No outside service needed:
1. ~~**Booth tagline and About required (WP4).**~~ Done (#156): launch checklist `missing`, admin `boothProfileMissing`, approval not blocked. Add them to the launch checklist and to Marketplace Admin's approval view. Do not block existing shops.
2. ~~**Review photos + "Verified purchase" label (WP8).**~~ Done (#157; 0019 not applied yet). Needs migration 0019 (for example `reviews.photos jsonb`, at most 3) and an owner-approved token. Show the photos on product pages and in the seller's Reviews page.
3. ~~**Bazaar Day description and cancel reason.**~~ Done (#158; migration **0020**, not applied yet). Originally planned as migration 0019: `bazaar_events.description` and `cancel_reason`. The API returns `''` and `null` today (see `docs/API_CONTRACT.md`). Could ship together with item 2.
4. ~~**My Shop Dashboard Money view (WP9).**~~ Done (#159): Payouts page, `money` on `GET /api/seller/payouts`. Earnings by week and pending vs paid payouts, from data the API already has. Money stays integer cents and is computed in the API.
5. ~~**Payout hold for new sellers (WP5/WP10).**~~ Done (#160): `payoutHold` setting, off by default; held transfers go out on the next run of transfer recovery after the hold ends (an operator command, no scheduler yet). Hold the first N days of payouts, with a Marketplace Admin switch. Money logic: needs tests; Stripe Connect only.
6. **Featured slots in Marketplace Admin (WP10).** Done (#161): settings key `featuredSchedule`, no migration.
7. **3-field seller signup (WP3).** Done (#162). No migration after all: `''` means "not added yet" in the NOT NULL text columns, the contract keeps its types (mobile-compatible), and approval needs a city and state (409 `LOCATION_REQUIRED`).

Needs an outside service or the owner's keys:
- ~~Live booths with video (WP6), web push "live now" and doorbell alerts.~~ Built (#LIVEPR, migration 0021). To switch on: a LiveKit Cloud project (`LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`) and VAPID keys (`bun run src/jobs/vapid-keys.ts`) on Railway.
- $19.99 seller subscription, Apple Pay / Google Pay, tax calculation: Stripe production setup.

Operations (owner):
- Release `dev` → `main` only on the owner's "merge ke main".
- New Netlify site (`docs/NETLIFY_ACCOUNT_SWITCH.md`), set `NEXT_PUBLIC_SITE_URL`.
- Check `RESEND_API_KEY` on Railway (reminder emails).
- Remove test products from the live site; the seller re-uploads the 6 Hollow Creek Studio photos.
- Database team brief (post-rollout tidy-up, PG 17.11 tests, reverse scripts for 0017-0018, proposal for 0019) was handed over on 2026-12-14.

## 7. How to start a new session

Tell Claude:

> Clone flienschyF/Vox-Booths, fetch the `dev` branch, read `docs/SESSION_HANDOFF.md` on `dev` and follow it.
