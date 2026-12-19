'use client'
import { useEffect, type ReactNode } from 'react'
import { useSession } from '../state/session'
import { useRoute, navigate } from '../lib/router'
import { LoadingBlock } from './ui'
import { DashboardShell } from '../dashboard/DashboardShell'
import { useT } from '../i18n'

const loginFor = (pathname: string, params: URLSearchParams) => '/login?next=' + encodeURIComponent(pathname + (params.toString() ? '?' + params : ''))

/** Client-side guard. The API enforces the same rules; this only keeps people out of screens they can't use. */
export function RequireRole({ role, children }: { role?: 'buyer' | 'seller' | 'admin'; children: ReactNode }) {
  const t = useT()
  const { user, ready } = useSession()
  const { pathname, params } = useRoute()
  const allowed = user && (!role || user.role === role)
  useEffect(() => {
    if (!ready) return
    if (!user) navigate(loginFor(pathname, params), { replace: true })
    else if (role && user.role !== role) navigate(user.role === 'admin' ? '/admin' : user.role === 'seller' ? '/studio' : '/sell', { replace: true })
  }, [ready, user, role, pathname])
  // Guarded pages keep at least a full screen, both while the session is checked and after, so the footer
  // starts below the fold and stays there whatever the page's length: it never jumps when the page arrives.
  return <div className="min-h-screen">{!ready || !allowed ? <LoadingBlock label={t('guard.checking')} /> : children}</div>
}

export function DashboardFrame({ admin = false, children }: { admin?: boolean; children: ReactNode }) {
  const { pathname } = useRoute()
  return <RequireRole role={admin ? 'admin' : 'seller'}><DashboardShell admin={admin} pathname={pathname}>{children}</DashboardShell></RequireRole>
}
