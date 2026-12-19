import { useT } from '../i18n'

export function TopBar() {
  const t = useT()
  return <div className="bg-band text-white">
    <p className="vb-shell m-0 py-2.5 text-center text-[13px] leading-snug">{t('home.open247')} <span aria-hidden="true">·</span> {t('home.liveHours')}</p>
  </div>
}
