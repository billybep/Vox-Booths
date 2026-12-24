# VoxBooths: session handoff

Read this at the start of any new Claude Code session, then follow it. Last updated: 2026-12-15 (Shippo tracking; deploy copy at `billybep/Vox-Booths`).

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

**Development happens here, in `flienschyF/Vox-Booths`** (feature PRs to `dev`, releases to `main` on the owner's
instruction). `billybep/Vox-Booths` is a copy connected to Netlify and Railway; the owner copies released work there by
hand. Don't push to it from this repo's sessions.

```
feature/<name>  ──PR──▶  dev  ──one PR when ready──▶  main  ──▶  copied to billybep/Vox-Booths  ──▶  deploy
```

- `main` auto-deploys: web to Netlify, API to Railway. Every merge to `main` costs Netlify credits.
- Every new feature gets its own `feature/...` branch from `dev`, and its PR targets **`dev`**.
- Never merge into `main` without the owner's explicit instruction. Collect ready features in `dev`, then make one PR from `dev` to `main`.
- A feature that ships a database migration: apply the migration to the database **before** `dev` is merged into `main` (Railway deploys the API at once).
- Netlify settings to keep: production branch `main`; branch deploys off (or production branch only); deploy previews off to save credits.

## 3. Repo and tooling notes

- Repo: `flienschyF/Vox-Booths` (deploy copy: `billybep/Vox-Booths`). Rules: see `CLAUDE.md` (money in cents, backend-only pricing, no home address, official UI terms).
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

- Applied migrations: **0001–0026**. 0015–0016 (Bazaar Day) were applied on 2026-12-10; 0017 (store hours) on 2026-12-13; 0018 (follows and reminders) on 2026-12-14; 0019 (review photos) on 2026-12-14; 0020 (Bazaar Day details), 0021 (live booths and push) and 0022 (shipping with Shippo) on 2026-12-15 (UTC); 0023 (seller subscriptions) on 2026-12-16 (UTC); 0024 (seller disputes) on 2026-12-18 (UTC), rehearsed on PG 17.11 with verify-disputes.sh 26/0 + 6/0; by the database team, with all verification checks passing (sha256, columns, tables, `vb_app` grants via `has_column_privilege`, no grants to anon/authenticated/PUBLIC, no SET or INHERIT membership of `postgres` in `vb_owner`). 0025 (Stripe error details) and 0026 (clear a refused payout setup) on 2026-12-24 (UTC), by Claude at the owner's request (taking over the database team's task): same wrapper, with two guards inside the transaction (the migration text must have the repository sha256, and the previous migration must be the latest); rehearsed first on a disposable cluster built to 0024 (provider errors 5/0 + 13/0, clearances 4/0 + 19/0, a changed text and a wrong order applied nothing); every verification query in `DB_TASKS_MAXWEL_0025.md` / `_0026.md` returned the expected value; `/api/health` stayed 200.
- 0022 (`0022_shipping_shippo`, PR #168) rehearsal by the database team on PG 17.11 at `dev` 5d30216: `verify-shipping.sh` 77/77 integration plus 7/7 reverse; step-3 checks passed (6 tables, `vendor_orders` defaults 0/'flat'/null, no existing order changed, both payout checks, function grants t,t,t,t,f, address grants t,f). Pending: none. Note: `verify-shipping.sh` has no `VBX_PG_IMAGE` (Docker) mode yet.
- 0023 (`0023_seller_subscriptions`, PR #175) rehearsal by the database team on PG 17.11 at `dev` 3f0a75f: `verify-subscriptions.sh` 26/26 integration plus 6/6 reverse (run with the #150 Docker block; the script has no `VBX_PG_IMAGE` mode yet). Step-3 checks passed: 2 tables, `vb_app` grants t,t,f,f,f, anon/authenticated f,f,f,f, both tables empty, `postgres` cannot act as `vb_owner`. sha256 matches `manifest.json`.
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
| Review photos + Verified purchase label (migration 0019, applied 2026-12-14) | Merged to `dev` (#157) |
| Bazaar Day description + cancel reason (migration 0020, applied 2026-12-15) | Merged to `dev` (#158) |
| My Shop Dashboard Money view: earnings by week, pending vs paid payouts (`money` on `GET /api/seller/payouts`; no migration) | Merged to `dev` (#159) |
| New-seller payout hold: Marketplace Admin switch `payoutHold` in Settings, transfers wait N days after the first paid sale (no migration) | Merged to `dev` (#160) |
| Scheduled featured slots (`featuredSchedule` setting, no migration) | Merged to `dev` (#161) |
| Quick Open Your Shop (shop name + account; city and state before approval) | Merged to `dev` (#162) |
| Live booths (LiveKit), doorbell and web push "live now" (migration 0021, applied 2026-12-15; `/studio/live`, booth room, Following alerts) | Merged to `dev` (#164). Needs `LIVEKIT_*` and `VAPID_*` on Railway, otherwise the features stay off |
| Shippo step 2: server-only client (`apps/api/src/lib/shippo.ts`, test-token guard, no routes yet) | Merged to `dev` (#167). Migration 0022 (PR #168) applied 2026-12-15. Seller shipping setup (ship-from and return address, package sizes, live-rates switch): merged (#169). Live carrier rates at checkout (per-shop service choice, stored 20-minute quotes, flat-rate fallback, 409 `SHIPPING_RATE_EXPIRED`/`_CHANGED`): merged (#170). Labels (rates, buy, PDF through the API, void; transfer = payout − label cost; My Orders, Money and finance show it): merged (#171), released to `main` (#172). Next: tracking webhook (`docs/SHIPPO_INTEGRATION_PLAN.md` §7) |
| Shippo tracking: webhook `POST /api/webhooks/shippo?token=`, event processor, reconcile job, buyer "Track package", Marketplace Admin › Shipments (`GET /api/admin/shipments`); runbook `docs/SHIPPO_RUNBOOK.md`; no migration | Merged (#174). Off without `SHIPPO_API_TOKEN` and `SHIPPO_WEBHOOK_TOKEN` |
| Seller plan: Starter (free) or Premium Booth $19.99/month with Stripe Billing (Checkout, billing portal, subscription webhooks, onboarding step "Choose your plan", `/studio/plan`); migration 0023 (applied 2026-12-16) | Merged (#175). Off without `STRIPE_PREMIUM_PRICE_ID` and Stripe test keys; before 0023 the page reads as unavailable |
| Stripe Tax behind `STRIPE_TAX_ENABLED` (per-shop Tax Calculations, fallback to the state rates, `taxSource` in the quote); Apple Pay / Google Pay through the Payment Element (`wallets: auto`) plus `bun run stripe:wallet-domain <domain>`; no migration | Merged (#176) |
| Marketplace Admin › Stripe check (`/admin/stripe`, `GET /api/admin/stripe/status`): right account, test mode, Connect, Premium price, Stripe Tax, wallet domains; no keys shown; no migration | Merged (#177) |
| Scheduler (`bun run scheduler`, a separate Railway service: expire checkouts, recover transfers and refunds, payment monitor) and operator alerts (`ALERT_WEBHOOK_URL`, Slack/Discord); runbook `docs/OPERATIONS_RUNBOOK.md`; no migration | Merged (#184) |
| Smarter search: typo tolerance (`meta.didYouMean`), best-match order for searches, header type-ahead (`GET /api/search/suggest`); no migration | Merged (#186) |
| Sales insights on My Shop Dashboard and Marketplace Admin (weekly sales, last 30 vs previous 30 days, average order, top products, top makers); `insights` field; no migration | #187 |
| Order CSV download on My Shop Dashboard › Orders (orders shown) and Marketplace Admin › Orders (one row per shop order); built in the browser from data the API already returns, amounts formatted from cents, formula cells neutralised; no API change, no migration | #189 |
| Security hardening: bounded per-IP login/register/reset limiter with `Retry-After` (on top of the database per-account lockout), security headers on every API response (`nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `no-store` on `/api/auth/*`), HSTS on the web; no migration | #191 |
| Chargeback protection (migration **0024**, applied 2026-12-18): Stripe `charge.dispute.*` webhooks record each shop order's share of a dispute and what can be recovered; that shop's transfers are held (`DISPUTE_HOLD`) while a dispute is open or lost; Marketplace Admin › Chargebacks (`/admin/disputes`) marks lost ones recovered or written off; sellers see a notice on Payouts. Recovery itself (transfer reversal) is manual in the Stripe Dashboard for now. DB task: `docs/database/DB_TASKS_MAXWEL_0024.md` | #193 |
| Sign-in security check: Cloudflare Turnstile CAPTCHA on sign-in and sign-up, off until the API has `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` (new owner uses their own Cloudflare account, see `docs/CAPTCHA_SETUP.md`); `GET /api/auth/captcha`, 422 `CAPTCHA_FAILED`; stays open if Cloudflare is down; no migration | #197 |
| Forgot password works again: `POST /api/auth/password-reset` calls `request_password_reset` (0009/0011) behind `PASSWORD_RESET_ENABLED` (default off = the old uniform 503); `GET /api/auth/password-reset` → `{available}`; per-IP limit 5/10 min + Turnstile when on; Forgot password page form with neutral confirmation; My Shop Dashboard › Account links to it. Needs the mail worker service and Resend: `docs/PASSWORD_RESET_SETUP.md`, DB task `docs/database/DB_TASKS_MAXWEL_PASSWORD_RESET.md`; no migration | #200 |
| Copy refresh: Open Your Shop names Premium Booth from `SELLER_PLANS` (chosen in My Shop Dashboard › Plan) instead of the old "Pro tools coming soon / waitlist" note; Plan page wording when Premium is not configured; Seller policy says when payouts are sent and when they are held (new shops, open chargebacks); no API change | #201 |
| Arabic language part 1: `vb_lang` cookie (English default, never auto-switched), language menu in header / phone menu / footer, header-footer-menus-tab bar translated and RTL, dashboards stay English (`EnglishOnly`), Plex Sans Arabic only for Arabic; page bodies in parts 2–4; no API change, no migration | #203 |
| Arabic language part 2: home, Shop All, product page, product/shop cards and reviews translated and RTL; Arabic plurals (`t.n`), `t.rich`, maker-written text keeps its own direction (`<bdi>`, `dir="auto"`), prices isolated LTR; API values unchanged; no API change, no migration | #204 |
| Arabic language part 3: booth page, Meet the Makers, Shop Local Makers, Bazaar Days, follow, doorbell, live viewer and notifications panel; date helpers and `shopMetaLine` take optional locale/labels (English default, dashboards and mobile unchanged); headings reveal as one piece in RTL; no API change, no migration | #205 |
| Arabic language part 4: bag, checkout, order page, account, sign-in/register/reset, Help (Arabic says English is binding), Open Your Shop, 404, page titles (`localMetadata`); buyer-visible API messages translated by exact English text (`src/i18n/apiText.ts`), codes and values unchanged; Stripe and Turnstile get the reader's language; Remind me hides after a Bazaar Day starts; no API change, no migration | #206 |
| Header fix: the desktop search box sits in a size container of the leftover space, so it never covers the main nav (English desktop shows the search icon, Arabic and tablet keep the box); admin featured-schedule e2e uses dates relative to today | #208 |
| Cleanup: removes `apps/web/hdr/*.png`, check screenshots committed by mistake in #208 | #210 |
| Page speed: self-hosted fonts (`src/fonts.css`, `public/fonts`, same family names, Latin preloaded), 1x logo/mark files, accurate hero `sizes`, AVIF; Netlify CDN caches public storefront HTML 60 s per `vb_lang` (never account/bag/checkout/orders/auth/dashboards); Arabic heading inner text keeps the heading font | #211 |
| Motion: View Transitions page fade (header and tab bar stay; card photo glides to the product page; 600 ms cap; off without the API or with reduced motion), add-to-bag bump/pop and "Added" tick (`src/motion/useBump.ts`), Lenis removed for native scrolling; `Providers.tsx` | #213 |
| Hero: photos change every 6 s on their own (no pause control; still automatic after arrows/swipe; held on hover/focus and hidden tab; off for reduced motion; counter announced only on manual change); new Site images slot `home.hero2` (hero photo 2), no DB change | #215 |
| Hero slideshow no longer pauses on hover/focus (pointer usually rests on the large hero); still off for hidden tab and reduced motion | #216 |
| Mini bag dialog after Add to bag (`BagDrawer.tsx`, side panel / phone bottom sheet); Recently viewed (`state/recent.tsx`, slugs only, fresh data via `/api/products?ids=`) on product, home and empty bag; empty bag shows saved, recently viewed, top rated | #218 |
| Empty header search shows recent searches (`lib/recentSearches.ts`, this browser) and category chips; Shop All price filter applies on its own (debounce, blur, Enter) with quick ranges, no Apply button; skipped view transitions handled | #220 |
| Shop All Load more below lg (?page=N = pages 1..N, list kept, focus to first new card); home category row = browse entries incl. Personalized Gifts with listing-photo fallback + slot `home.catPersonalized`; Open Your Shop two plan cards (Premium promises nothing unbuilt); `/api/home` `proof` (real counts, verified 4+ reviews, floors) shown as Loved by buyers | #222 |
| Accessibility pass (axe, 14 pages, light/dark, desktop/phone: 0 findings): hidden h2 before result cards, sign-in title is h1, `Stars` role=img, AA contrast for Open Your Shop notes, Bazaar Days eyebrow and dark booth kickers (`readableAccentDark`) | #224 |
| Stripe Connected accounts webhook: optional `STRIPE_CONNECT_WEBHOOK_SECRET` for the second Stripe endpoint (`account.updated` from sellers); Connect-signed deliveries only update seller account status, anything else is ignored; Marketplace Admin › Stripe shows whether it is set; not in the digest; no migration | #226 |
| Media storage on Cloudflare R2: `S3_*` all or nothing at startup, `NEXT_PUBLIC_MEDIA_BASE_URL` adds the bucket host to next/image (`imageSrcProps` passes other hosts through unoptimized), setup guide `docs/MEDIA_STORAGE_R2.md`; no DB change. Live API currently saves photos on Railway's disk, which is wiped on deploy without a volume at `/app/apps/api/uploads` | #228 |
| Stripe Accounts v2 for seller payouts: Stripe refused `POST /v1/accounts` (HTTP 400) for this platform, so accounts are created with `POST /v2/core/accounts` (recipient, Express Dashboard), linked with `/v2/core/account_links` and read with `/v2/core/accounts/{id}`; `GET /api/seller/payouts` re-reads an onboarding account; no migration (`docs/API_CONTRACT.md` › Stripe Accounts v2) | #231. The Vain Luxuries journal row from the refused v1 request (no account was created) is cleared with Marketplace Admin's "Clear failed setup" after the deploy (#233), not by hand |
| Stripe error details for payout setups: a refused Connect request keeps Stripe's error type, code, parameter, message and `Request-Id` on the journal row; Marketplace Admin › Stripe lists "Payout setups needing review" with a link to Stripe's logs (`GET /api/admin/stripe/connect-reviews`). Migration **0025** applied on 2026-12-24 (`docs/database/DB_TASKS_MAXWEL_0025.md`); the API works before and after it | #232 |
| Clear a payout setup that Stripe refused: Marketplace Admin › Stripe › "Clear failed setup" for a single request Stripe answered with HTTP 400/401/403/404 and no account; the API scans Stripe's connected accounts first, then `rearm_connect_operation()` keeps the old request in `connect_operation_clearances` and re-arms the journal row with a new key (nothing deleted; `POST /api/admin/stripe/connect-reviews/:shopId/clear`). Migration **0026** applied on 2026-12-24 (`docs/database/DB_TASKS_MAXWEL_0026.md`); the button shows once the API with #233 is deployed | #233. 0025 and 0026 are applied; once the API with #233 is deployed, clear Vain Luxuries with the button (owner's choice on 2026-12-24, no manual delete) |
| Marketplace Admin › Stripe check: "Public details shown to sellers" (name, https website, support contact) and "Branding on payout setup" (icon or logo, brand color) from the same `GET /v1/account`; advisory, never gate "Ready for test payments"; no migration (`docs/STRIPE_SETUP.md` § 1 step 5) | #234 |
| Stripe smoke test before deploys that touch Stripe: `cd apps/api && bun run stripe:smoke -- --run` sends the API's own requests to the Stripe test account (platform account, Accounts v2 seller account, onboarding link, status read, $12.34 card payment and refund, then closes the account) and prints Stripe's message and request id for a refused step; manual checklist in `docs/STRIPE_SMOKE_TEST.md`; not yet run against real Stripe (needs the Railway test variables) | #235 |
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

Done in `dev` (not yet on `main`): follow + reminders (#144), launch checklist + Today + Your audience (#146), store hours days off (#147), booth "Find us at Bazaar Days" (#148), 3 photos to publish (#153), booth tagline + About required (#156), review photos (#157), Bazaar Day description + cancel reason (#158), Money view (#159).

No outside service needed:
1. ~~**Booth tagline and About required (WP4).**~~ Done (#156): launch checklist `missing`, admin `boothProfileMissing`, approval not blocked. Add them to the launch checklist and to Marketplace Admin's approval view. Do not block existing shops.
2. ~~**Review photos + "Verified purchase" label (WP8).**~~ Done (#157; 0019 applied 2026-12-14). Needs migration 0019 (for example `reviews.photos jsonb`, at most 3) and an owner-approved token. Show the photos on product pages and in the seller's Reviews page.
3. ~~**Bazaar Day description and cancel reason.**~~ Done (#158; migration **0020**, applied 2026-12-15). Originally planned as migration 0019: `bazaar_events.description` and `cancel_reason`. The API returns `''` and `null` today (see `docs/API_CONTRACT.md`). Could ship together with item 2.
4. ~~**My Shop Dashboard Money view (WP9).**~~ Done (#159): Payouts page, `money` on `GET /api/seller/payouts`. Earnings by week and pending vs paid payouts, from data the API already has. Money stays integer cents and is computed in the API.
5. ~~**Payout hold for new sellers (WP5/WP10).**~~ Done (#160): `payoutHold` setting, off by default; held transfers go out on the next run of transfer recovery after the hold ends (an operator command, no scheduler yet). Hold the first N days of payouts, with a Marketplace Admin switch. Money logic: needs tests; Stripe Connect only.
6. **Featured slots in Marketplace Admin (WP10).** Done (#161): settings key `featuredSchedule`, no migration.
7. **3-field seller signup (WP3).** Done (#162). No migration after all: `''` means "not added yet" in the NOT NULL text columns, the contract keeps its types (mobile-compatible), and approval needs a city and state (409 `LOCATION_REQUIRED`).

Needs an outside service or the owner's keys:
- ~~Live booths with video (WP6), web push "live now" and doorbell alerts.~~ Built (#164, migration 0021). To switch on: a LiveKit Cloud project (`LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`) and VAPID keys (`bun run src/jobs/vapid-keys.ts`) on Railway.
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
