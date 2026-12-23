// Photos uploaded by sellers and staff live either on the API's own disk (/uploads/…) or, once media storage is set up,
// in a Cloudflare R2 bucket with its own public address (docs/MEDIA_STORAGE_R2.md). next/image only resizes photos from
// hosts listed in next.config.mjs (images.remotePatterns, built from NEXT_PUBLIC_MEDIA_BASE_URL); any other absolute
// address is shown as it is (unoptimized), so an unlisted host can never break a page.

/** Origin of the media bucket's public address, or null when media storage is not configured for the web build. */
export function mediaOrigin(base: string | undefined = process.env.NEXT_PUBLIC_MEDIA_BASE_URL): string | null {
  if (!base) return null
  try { const u = new URL(base); return u.protocol === 'https:' ? u.origin : null } catch { return null }
}

/** Props for next/image: resize same-site paths and the media bucket; pass any other absolute address through. */
export function imageSrcProps(src: string, base?: string): { src: string; unoptimized: boolean } {
  if (src.startsWith('/') && !src.startsWith('//')) return { src, unoptimized: false }
  let origin: string | null = null
  try { origin = new URL(src).origin } catch { return { src, unoptimized: true } }
  const media = mediaOrigin(base ?? process.env.NEXT_PUBLIC_MEDIA_BASE_URL)
  return { src, unoptimized: !media || origin !== media }
}

