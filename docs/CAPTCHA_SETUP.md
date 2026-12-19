# Sign-in security check (Cloudflare Turnstile)

VoxBooths can show a security check on **Sign in** and **Create account** to stop bots trying thousands of passwords or making
fake accounts. It is **off** until the keys below are set, and it works on top of the protections that are always on
(per-IP limit with `Retry-After`, per-account lockout in the database, staff MFA).

Turnstile is free and usually invisible to real people (no puzzles).

## Turn it on (about 5 minutes)

1. Sign in to the Cloudflare dashboard with the **company's** account (whoever owns VoxBooths), open **Turnstile** and choose **Add widget**.
2. Name it `VoxBooths`, add the web domains (for example `voxbooths.com`, `www.voxbooths.com`, and `localhost` for testing), widget mode **Managed**.
3. Copy the two keys:
   - **Site key**: public, it is shown in the page.
   - **Secret key**: private. Never put it in the repo, chat or Netlify.
4. On the **API** server (Railway), set both:
   ```
   TURNSTILE_SITE_KEY=<site key>
   TURNSTILE_SECRET_KEY=<secret key>
   ```
   and redeploy. Nothing is needed on Netlify: the pages ask the API whether to show the check.
5. Open `/login`: the check appears above **Sign in**.

To turn it off, remove both settings and redeploy. Setting only one of them stops the API from starting, on purpose.

## Handing VoxBooths to a new owner

Create a new widget in the new owner's Cloudflare account, replace both settings on the API, and delete the old widget.

## Good to know

- If Cloudflare is down, sign-in stays open (the other protections still apply) and the API logs `captcha_unavailable`.
  A wrong secret logs `captcha_misconfigured`: check the keys.
- Testing keys from Cloudflare (always pass): site `1x00000000000000000000AA`, secret `1x0000000000000000000000000000000AA`.
- The mobile app must send the token too before the check is turned on for it (see `docs/API_CONTRACT.md`).
