import { localMetadata } from '../../../src/i18n/metadata'
import type { ReactNode } from 'react'

export const generateMetadata = localMetadata('meta.checkout', 'meta.checkoutDesc')
export default function Layout({ children }: { children: ReactNode }) { return children }
