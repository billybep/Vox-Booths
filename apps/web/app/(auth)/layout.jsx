import { Suspense } from 'react'
import { localMetadata } from '../../src/i18n/metadata'
export const generateMetadata = localMetadata('meta.auth', undefined, { robots: { index: false } })
export default function AuthLayout({ children }) { return <Suspense fallback={null}>{children}</Suspense> }
