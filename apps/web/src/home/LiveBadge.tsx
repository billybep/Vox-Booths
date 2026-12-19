'use client'
import { useT } from '../i18n'

/** "Live" pill with an orange dot. Generic: reused by the Bazaar Day pages. */
export function LiveBadge({ label, className = '' }: { label?: string; className?: string }) {
  const t = useT()
  return <span className={'inline-flex items-center gap-1.5 rounded-full bg-surface px-2.5 py-[3px] text-[12px] font-semibold leading-snug text-live-ink  ' + className}>
    <span aria-hidden="true" className="size-2 rounded-full bg-live" />{label ?? t('live.badge')}
  </span>
}
