// Booth profile completeness (WP4). The API decides which fields are empty (`missing` on the launch checklist's booth step,
// `boothProfileMissing` on Marketplace Admin's seller list); this only turns those keys into words.
export const BOOTH_FIELD_LABEL: Record<string, string> = { logo: 'logo', cover: 'cover photo', tagline: 'tagline', story: 'About the Maker story', location: 'city and state' }

/** ['tagline', 'story'] → "tagline and About the Maker story". Unknown keys are skipped; nothing known gives ''. */
export function missingBoothText(missing: unknown): string {
  const names = (Array.isArray(missing) ? missing : []).map((k) => BOOTH_FIELD_LABEL[String(k)]).filter((n): n is string => !!n)
  if (names.length < 2) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}
