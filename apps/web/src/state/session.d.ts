import type { ReactNode } from 'react'

export interface SessionUser { id: string; email: string; fullName: string; role: 'buyer' | 'seller' | 'admin'; staffRole?: string | null; shopId?: string }
export interface Session {
  user: SessionUser | null
  ready: boolean
  login: (body: { email: string; password: string; totp?: string; captchaToken?: string }) => Promise<SessionUser>
  register: (body: { fullName: string; email: string; password: string; captchaToken?: string }) => Promise<SessionUser>
  logout: () => Promise<boolean>
  refreshUser: () => Promise<SessionUser | null>
  setUser: (user: SessionUser | null) => void
}
export function SessionProvider(props: { children: ReactNode }): ReactNode
export function useSession(): Session
