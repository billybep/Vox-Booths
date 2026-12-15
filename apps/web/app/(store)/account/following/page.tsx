'use client'
import { AccountFollowing } from '../../../../src/views/Account'
import { RequireRole } from '../../../../src/components/Guards'
export default function Page() { return <RequireRole><AccountFollowing /></RequireRole> }
