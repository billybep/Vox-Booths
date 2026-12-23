# Media storage on Cloudflare R2

Who: whoever manages Cloudflare, Railway and Netlify. Why: without a bucket, the API saves uploaded photos (listing
photos, shop logos, review photos, Site images) on its own disk. On Railway that disk is wiped on every deploy unless
the service has a volume mounted at `/app/apps/api/uploads`. A bucket keeps photos safe across deploys and serves
them from Cloudflare's network.

The code already supports any S3-compatible store (`storeFile` in `apps/api/src/lib/services.ts`). Nothing changes
for sellers: they upload the same way.

**Cost.** R2's free tier covers 10 GB of storage a month and has no charge for downloads (egress). Cloudflare may ask
for a card to turn R2 on; nothing is charged below the free tier.

## 1. Cloudflare: bucket

1. dash.cloudflare.com, signed in with the **company (Voxlumedia) account** → **R2 Object Storage** → turn it on.
2. **Create bucket**: name `voxbooths-media`, location *Automatic*, storage class *Standard*.
3. Public address, one of:
   - **Custom domain (recommended for launch)**: bucket → *Settings* → *Custom Domains* → `media.voxbooths.com`.
     Needs `voxbooths.com` on Cloudflare DNS. Cached at Cloudflare's edge.
   - **r2.dev address (fine for testing)**: bucket → *Settings* → *Public Development URL* → *Allow*. Gives
     `https://pub-….r2.dev`. Cloudflare rate-limits it; don't launch on it.
4. No CORS rule is needed: browsers only display the photos; uploads go through the API.

## 2. Cloudflare: access key

R2 → **Manage API tokens** → **Create API token**: permission *Object Read & Write*, applied to the bucket
`voxbooths-media` only, no expiry (or note the date). Copy the **Access Key ID** and **Secret Access Key** straight
into Railway. The secret is shown once; never paste it into chat, tickets or the repo.

## 3. Railway (API service) → Variables

All five or none: the API refuses to start with a half-filled set and names what is missing.

| Variable | Value |
| --- | --- |
| `S3_BUCKET` | `voxbooths-media` |
| `S3_ENDPOINT` | `https://<account id>.r2.cloudflarestorage.com` (R2 overview page, "S3 API") |
| `S3_ACCESS_KEY_ID` | from step 2 |
| `S3_SECRET_ACCESS_KEY` | from step 2 (secret) |
| `S3_PUBLIC_BASE_URL` | `https://media.voxbooths.com` or the `https://pub-….r2.dev` address, no trailing slash |

Deploy. New uploads now go to the bucket.

## 4. Netlify (web) → Environment variables

| Variable | Value |
| --- | --- |
| `NEXT_PUBLIC_MEDIA_BASE_URL` | the same value as `S3_PUBLIC_BASE_URL` (public, not a secret) |

Trigger a deploy: the value is read at build time. It lets `next/image` resize bucket photos (home hero, sell band).
Without it those photos still show, only unresized (`apps/web/src/lib/mediaImage.ts`).

## 5. Check

1. As a seller, upload a listing photo in My Shop Dashboard. The photo address starts with the public address above.
2. Open the listing in a private window: the photo shows.
3. Marketplace Admin › Site images: replace a home photo; the home page shows it after the CDN refresh (about 60 s).
4. Redeploy the API: the photos are still there.

## Photos uploaded before the switch

They keep their old `…/uploads/…` addresses on the API's disk. If the API service had no volume, those files are
already gone and the sellers need to upload them again. If it had a volume, the files can be copied into the bucket and
their addresses rewritten in the database; that is a separate task for the database team (ask for it; nothing in this
change touches the database).
