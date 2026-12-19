import 'server-only'
import type { Metadata } from 'next'
import { getLocale } from './server'
import { translate } from './translate'
import type { MessageKey } from './en'

/** generateMetadata for a page whose title and description come from the dictionary (English unless vb_lang says otherwise). */
export const localMetadata = (title: MessageKey, description?: MessageKey, extra: Metadata = {}) => async (): Promise<Metadata> => {
  const locale = await getLocale()
  return { ...extra, title: translate(locale, title), ...(description ? { description: translate(locale, description) } : {}) }
}
