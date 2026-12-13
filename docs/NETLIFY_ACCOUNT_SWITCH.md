# Moving the web to a new Netlify account (one production deploy)

Goal: move `voxbooths.com` from the old Netlify account (credits used up) to a new account, and spend **one** production build doing it. The API stays on Railway and the database on Supabase; only the web host changes. Status checked on 2026-12-13.

## 0. Where things stand

| Piece | State on 2026-12-13 |
| --- | --- |
| API (Railway) | Up to date with `main`: `/api/health` and `/api/bazaar-days` return 200 |
| Web (old Netlify) | Behind `main`: `/bazaar-days` returns 404 because no build could run |
| `dev` | `main` + `docs/SESSION_HANDOFF.md` |
| Store hours (PR #139, draft, base `dev`) | Needs migration 0017 on the database first; `/api/store-hours/today` returns 404 |
| Sitemap / social links | Point to `https://voxbazaar.com` because `NEXT_PUBLIC_SITE_URL` is not set on the web host |

## 1. Before the deploy (all of it lands in `dev` first)

1. **Migration 0017, then PR #139.** Apply `0017` to the database with a short-lived token that is revoked afterwards, then merge PR #139 into `dev`. Order matters: merging `main` makes Railway deploy the API at once, and that API reads the store-hours table.
2. **Product photo URLs.** Live listings hold two kinds of bad photo URLs:
   - `https://voxbazaar.netlify.app/uploads/<name>` (3 photos). The files exist, but the host belongs to the old account and stops working when that site is removed. Rewrite them in the database to `https://voxbooths.com/uploads/<name>`; this is a data change and needs the owner's written approval and a short-lived token.
   - `http://localhost:4000/uploads/<name>` (6 photos, one shop). The files are not on the server (404), so a URL rewrite cannot fix them. The seller re-uploads those photos from My Shop Dashboard.
3. **Railway variables** (Railway redeploys the API; this costs no Netlify credit):

   | Variable | New value |
   | --- | --- |
   | `PUBLIC_API_URL` | `https://voxbooths.com` (new uploads are saved under this origin) |
   | `WEB_URL` | `https://voxbooths.com` |
   | `CORS_ORIGINS` | include `https://voxbooths.com` and `https://www.voxbooths.com` |

4. **One PR `dev` → `main`**, merged only on the owner's instruction, after steps 1–3.

## 2. The new Netlify account

1. *Add new site → Import from Git →* `flienschyF/Vox-Booths`. Build settings come from `netlify.toml`; leave the form fields empty.
2. **Before the first build**, set *Site configuration → Environment variables*:

   | Variable | Value |
   | --- | --- |
   | `API_URL` | the Railway URL, no trailing slash |
   | `NEXT_PUBLIC_SITE_URL` | `https://voxbooths.com` |
   | `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | the Stripe **test** publishable key, only if checkout should be tried |

   Never add any other `NEXT_PUBLIC_*` value: it is shipped to every browser.
3. *Build & deploy → Branches and deploy contexts*: production branch `main`; **branch deploys off**; **deploy previews off**. Otherwise every PR into `dev` starts a build.
4. **Domain.** Remove `voxbooths.com` and `www.voxbooths.com` from the old site, then add them to the new one. If the DNS zone is hosted on Netlify DNS in the old account, move the zone too; otherwise update the records at the registrar as the new site asks. Wait for the HTTPS certificate.
5. Let the first build run once, after `main` has everything from section 1.

## 3. Checks after the deploy

```
curl -s -o /dev/null -w '%{http_code}\n' https://voxbooths.com/
curl -s -o /dev/null -w '%{http_code}\n' https://voxbooths.com/bazaar-days
curl -s -o /dev/null -w '%{http_code}\n' https://voxbooths.com/api/health
curl -s -o /dev/null -w '%{http_code}\n' https://voxbooths.com/api/store-hours/today
curl -s https://voxbooths.com/sitemap.xml | head -5
```

Expected: `200` for each, and the sitemap lists `https://voxbooths.com/...`. Open a product page and check that every photo loads, then sign in as a seller and as an admin.

## 4. After the switch

- Delete the old Netlify site only after every photo URL points to `voxbooths.com`.
- Keep collecting features in `dev`; merge `dev` → `main` only when a release is ready (see `docs/SESSION_HANDOFF.md`).
