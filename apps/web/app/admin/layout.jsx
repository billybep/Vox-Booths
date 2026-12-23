import { Suspense } from 'react'
import { DashboardFrame } from '../../src/components/Guards'
import { LoadingBlock } from '../../src/components/ui'
import { EnglishOnly } from '../../src/components/EnglishOnly'
export const metadata = { title: 'Marketplace Admin', robots: { index: false } }
// The fallback is what the server sends before the app has loaded: a status message, never a blank page.
export default function AdminLayout({ children }) { return <EnglishOnly><Suspense fallback={<LoadingBlock label="Checking your account…" />}><DashboardFrame admin>{children}</DashboardFrame></Suspense></EnglishOnly> }
