'use client'
import { useState, useRef, useEffect, type FormEvent } from 'react'
import { validateAdminReason, saveAdminUserChange, adminUserChangeError, adminUserChangeSignInPath } from '../lib/adminUserChange'
import { ArrowDown, ArrowUp, ClipboardList, DollarSign, Flag, Plus, Store, UserPlus } from 'lucide-react'
import { api } from '../api'
import { useResource, fieldErrors } from '../lib/useResource'
import { DashBadge, DashCard, DashEmpty, DashStat, DashTitle, ConfirmModal } from '../dashboard/DashboardShell'
import { Async, FieldError, FormAlert, statusLabel } from '../components/ui'
import { formatCents, formatDate } from '../lib/format'
import { can, STAFF_ROLE_LABEL } from '@voxbazaar/shared'
import { useSession } from '../state/session'
import { navigate } from '../lib/router'
import { Media } from '../components/Cards'
import { useAnnounce } from './ui'
import { CategoryImagePanel } from './ImageEditors'

// Overview, Sellers & verification, Orders & refunds, Listings, Reports & reviews, Audit log and Settings live in their own .tsx files.

// ---------------- Users & staff ----------------
export function AdminUsers() {
  const { user: me } = useSession()
  const [q, setQ] = useState(''), [role, setRole] = useState('')
  const res = useResource<any[]>(() => api.admin.users({ q, role }), [q, role])
  const [adding, setAdding] = useState(false), [error, setError] = useState<any>(null), [change, setChange] = useState<any>(null)
  // The one-time enrollment token lives only in this state; closing its dialog discards it.
  const [enrollment, setEnrollment] = useState<{ token: string; email: string } | null>(null)
  const showToken = (result: any, email: string) => { if (result?.enrollmentToken) setEnrollment({ token: result.enrollmentToken, email }) }
  const update = (user: any, body: any) => { setError(null); setChange({ user, body }) }
  const canStaff = can(me, 'staff:manage')
  return <>
    <DashTitle label="MARKETPLACE ADMIN / USERS" title="Users & staff" description="Find accounts, disable abusive users and manage who can access Marketplace Admin."
      actions={canStaff && <button className="vb-button" onClick={() => setAdding(true)}><UserPlus size={17} /> Add staff</button>} />
    {error && <FormAlert error={error} />}
    <div className="vb-admin-filters">
      <input className="vb-admin-search-input" placeholder="Search name or email" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search users" />
      <select value={role} onChange={(e) => setRole(e.target.value)} aria-label="Filter by role"><option value="">All roles</option><option value="buyer">Buyers</option><option value="seller">Sellers</option><option value="admin">Staff</option></select>
    </div>
    <Async resource={res} skeleton="list">{(list) => <DashCard><div className="vb-dash-table-wrap"><table className="vb-dash-table">
      <thead><tr><th>User</th><th>Role</th><th>Orders</th><th>Joined</th><th>Status</th><th><span className="vb-sr-only">Actions</span></th></tr></thead>
      <tbody>{list.map((u: any) => <tr key={u.id}>
        <td><b>{u.fullName}</b><small className="vb-dash-table-sub"> {u.email}</small></td>
        <td>{u.role === 'admin' ? (canStaff && u.id !== me?.id
          ? <select value={u.staffRole || ''} onChange={(e) => update(u, { staffRole: e.target.value || null })} aria-label={`Staff role for ${u.email}`}>
              {Object.entries(STAFF_ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}<option value="">Remove staff access</option></select>
          : (STAFF_ROLE_LABEL as Record<string, string>)[u.staffRole]) : u.role === 'seller' ? `Seller · ${u.shopName || ''}` : 'Buyer'}</td>
        <td>{u.orderCount}</td><td>{formatDate(u.createdAt)}</td>
        <td><DashBadge status={u.status} label={statusLabel(u.status)} /></td>
        <td>{u.id !== me?.id && (u.role !== 'admin' || canStaff) && <button className="vb-outline-button" onClick={() => update(u, { status: u.status === 'active' ? 'disabled' : 'active' })}>{u.status === 'active' ? 'Disable' : 'Enable'}</button>}</td>
      </tr>)}</tbody></table></div>{!list.length && <DashEmpty title="No users found" description="Try a different search." />}</DashCard>}</Async>
    {change && <AdminUserChangeModal change={change} onClose={() => setChange(null)} onDone={(result: any) => { showToken(result, change.user.email); setChange(null); res.reload() }} />}
    {adding && <AddStaffModal onClose={() => setAdding(false)} onDone={(result: any, email: string) => { showToken(result, email); setAdding(false); res.reload() }} />}
    {enrollment && <EnrollmentTokenDialog enrollment={enrollment} onClose={() => setEnrollment(null)} />}
  </>
}
// One way out: "I’ve saved it", Esc and a backdrop click all close the dialog, and closing discards the token.
function EnrollmentTokenDialog({ enrollment, onClose }: { enrollment: { token: string; email: string }; onClose: () => void }) {
  const [copied, setCopied] = useState<boolean | null>(null)
  const copy = () => navigator.clipboard?.writeText(enrollment.token).then(() => setCopied(true), () => setCopied(false))
  useEffect(() => { const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }; document.addEventListener('keydown', esc); return () => document.removeEventListener('keydown', esc) }, [onClose])
  return <div className="vb-modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
    <section className="vb-modal" role="alertdialog" aria-modal="true" aria-labelledby="enrollment-token-title" aria-describedby="enrollment-token-once">
      <h2 id="enrollment-token-title">Enrollment token</h2>
      <p>Give this token to {enrollment.email}. They enter it at <b>/staff-setup</b> to set up their authenticator.</p>
      <p id="enrollment-token-once"><strong>This token is shown only once.</strong></p>
      <div className="vb-modal-field"><label htmlFor="enrollment-token">Token</label>
        <div className="flex gap-2"><input id="enrollment-token" readOnly value={enrollment.token} onFocus={(e) => e.currentTarget.select()} autoComplete="off" spellCheck={false} className="min-w-0 flex-1 font-mono" />
          <button type="button" className="vb-outline-button shrink-0" onClick={copy}>Copy</button></div></div>
      <p className="vb-dash-body-copy" role="status">{copied === true ? 'Copied. ' : copied === false ? 'Copy failed: select the token and copy it manually. ' : ''}Valid 72 hours, single use. Hand it over privately.</p>
      <div className="vb-modal-buttons"><button type="button" className="vb-button" onClick={onClose} autoFocus>I’ve saved it</button></div>
    </section>
  </div>
}
function AdminUserChangeModal({ change, onClose, onDone }: { change: any; onClose: () => void; onDone: (result: any) => void }) {
 const [reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState<any>(null),[attempted,setAttempted]=useState(false),locked=useRef(false)
 const local=validateAdminReason(reason),failure:any=error?adminUserChangeError(error):{},field=failure.reason||(attempted?local:null)
 const confirm=async()=>{setAttempted(true);if(locked.current||local)return;locked.current=true;setBusy(true);setError(null);try{onDone(await saveAdminUserChange(api.admin.updateUser,change.user.id,change.body,reason))}catch(e){setError(e)}finally{locked.current=false;setBusy(false)}}
 return <ConfirmModal title="Confirm user change" detail={`Update ${change.user.email}. This reason is recorded in the audit log.`} confirmLabel={busy?'Saving…':'Save change'} confirmDisabled={busy||!!local} cancelDisabled={busy} onConfirm={confirm} onClose={()=>{if(!locked.current)onClose()}}>
  <div className="vb-modal-field"><label htmlFor="admin-user-change-reason">Reason</label><textarea id="admin-user-change-reason" value={reason} onChange={e=>{setReason(e.target.value);setError(null)}} onBlur={()=>setAttempted(true)} minLength={5} maxLength={500} rows={3} required aria-invalid={!!field} aria-describedby={field?'admin-change-reason-error':undefined}/></div>
  {field&&<p id="admin-change-reason-error" className="vb-field-error" role="alert">{field}</p>}
  <p className="vb-dash-body-copy">5–500 characters. Do not include passwords or payment details.</p>
  {failure.message&&<p className="vb-form-error" role="alert">{failure.message} {failure.signIn&&<button type="button" onClick={()=>navigate(adminUserChangeSignInPath)}>Sign in again</button>}</p>}
 </ConfirmModal>
}
function AddStaffModal({ onClose, onDone }: { onClose: () => void; onDone: (result: any, email: string) => void }) {
  const [f, setF] = useState({ email: '', fullName: '', staffRole: 'support', password: '', reason: '' }), [error, setError] = useState<any>(null), [attempted, setAttempted] = useState(false), [busy, setBusy] = useState(false)
  // Only 422 details are field errors; a 409's details name its cause (details[].reason), not a form field.
  const errs: Record<string, string> = error?.status === 422 ? fieldErrors(error) : {}, localReason = validateAdminReason(f.reason)
  const reasonError = errs.reason || (attempted ? localReason : null)
  const general: any = error && !Object.keys(errs).length ? (error.status === 409 ? (error.code === 'ACCOUNT_CONFLICT' ? adminUserChangeError(error) : { message: error.message })
    : [401, 403, 503].includes(error.status) ? adminUserChangeError(error) : null) : null
  const confirm = async () => {
    setAttempted(true); if (localReason || busy) return
    setBusy(true); setError(null)
    try { onDone(await api.admin.addStaff({ ...f, reason: f.reason.trim() }), f.email.trim().toLowerCase()) } catch (e) { setError(e) } finally { setBusy(false) }
  }
  const set = (k: string, v: string) => { setF((x) => ({ ...x, [k]: v })); setError(null) }
  return <ConfirmModal title="Add a staff member" detail="Use a work email. Existing buyer accounts are promoted; new accounts get the temporary password below." confirmLabel={busy ? 'Saving…' : 'Add staff'} confirmDisabled={busy} cancelDisabled={busy} onConfirm={confirm} onClose={() => { if (!busy) onClose() }}>
    <label className="vb-modal-field">Email<input type="email" value={f.email} onChange={(e) => set('email', e.target.value)} /><FieldError message={errs.email} /></label>
    <label className="vb-modal-field">Full name<input value={f.fullName} onChange={(e) => set('fullName', e.target.value)} /><FieldError message={errs.fullName} /></label>
    <label className="vb-modal-field">Role<select value={f.staffRole} onChange={(e) => set('staffRole', e.target.value)}>{Object.entries(STAFF_ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select><FieldError message={errs.staffRole} /></label>
    <label className="vb-modal-field">Temporary password<input type="text" value={f.password} onChange={(e) => set('password', e.target.value)} autoComplete="off" /><FieldError message={errs.password} /></label>
    <div className="vb-modal-field"><label htmlFor="add-staff-reason">Reason</label><textarea id="add-staff-reason" value={f.reason} onChange={(e) => set('reason', e.target.value)} onBlur={() => setAttempted(true)} minLength={5} maxLength={500} rows={3} required
      aria-invalid={!!reasonError} aria-describedby={reasonError ? 'add-staff-reason-error add-staff-reason-hint' : 'add-staff-reason-hint'} /></div>
    {reasonError && <p id="add-staff-reason-error" className="vb-field-error" role="alert">{reasonError}</p>}
    <p id="add-staff-reason-hint" className="vb-dash-body-copy">5–500 characters. Recorded in the audit log when an existing account is promoted. Do not include passwords or payment details.</p>
    <p className="vb-dash-body-copy">Support: orders, refunds, users. Moderator: sellers, listings, reports. Super Admin: everything, including staff, finance and settings.</p>
    {general && <p className="vb-form-error" role="alert">{general.message} {general.signIn && <button type="button" onClick={() => navigate(adminUserChangeSignInPath)}>Sign in again</button>}</p>}
    {error && !Object.keys(errs).length && !general && <FormAlert error={error} />}
  </ConfirmModal>
}

// ---------------- Categories ----------------
export function AdminCategories() {
  const res = useResource<any[]>(() => api.admin.categories(), [])
  const [photoFor, setPhotoFor] = useState<any>(null)
  const [notice, announce] = useAnnounce()
  const [name, setName] = useState(''), [error, setError] = useState<any>(null)
  const add = async (e: FormEvent) => { e.preventDefault(); setError(null); try { await api.admin.addCategory({ name }); setName(''); res.reload() } catch (err) { setError(err) } }
  const patch = async (c: any, body: any) => { setError(null); try { await api.admin.updateCategory(c.slug, body); res.reload() } catch (err) { setError(err) } }
  return <>
    <DashTitle label="MARKETPLACE ADMIN / CATEGORIES" title="Categories" description="What buyers can browse by. Hidden categories keep their products but disappear from navigation and filters." />
    {notice}
    {error && <FormAlert error={error} />}
    <DashCard title="Add a category"><form className="vb-admin-filters" onSubmit={add}><input className="vb-admin-search-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Personalized Gifts" aria-label="Category name" /><button className="vb-button" type="submit" disabled={!name.trim()}><Plus size={16} /> Add</button></form>
      <FieldError message={fieldErrors(error).name} /><p className="vb-dash-body-copy">Food categories are not accepted at launch.</p></DashCard>
    <Async resource={res} skeleton="list">{(list) => <DashCard title={`${list.length} categories`}><div className="vb-dash-table-wrap"><table className="vb-dash-table">
      <thead><tr><th>Order</th><th>Photo</th><th>Name</th><th>Products</th><th>Visible</th><th><span className="vb-sr-only">Actions</span></th></tr></thead>
      <tbody>{list.map((c: any, i: number) => <tr key={c.slug}>
        <td><div className="vb-dash-row-actions"><button className="vb-outline-button" aria-label={`Move ${c.name} up`} disabled={i === 0} onClick={() => patch(c, { position: list[i - 1].position - 1 })}><ArrowUp size={14} /></button><button className="vb-outline-button" aria-label={`Move ${c.name} down`} disabled={i === list.length - 1} onClick={() => patch(c, { position: list[i + 1].position + 1 })}><ArrowDown size={14} /></button></div></td>
        <td><button type="button" className="btn-reset block size-14 overflow-hidden rounded-lg bg-photo" onClick={() => setPhotoFor(c)} aria-label={`Change the ${c.name} tile photo`}><Media src={c.image || null} alt="" className="size-full" /></button></td>
        <td><b>{c.name}</b><small className="vb-dash-table-sub"> /{c.slug}</small></td><td>{c.productCount}</td>
        <td><DashBadge status={c.active ? 'active' : 'disabled'} label={c.active ? 'Visible' : 'Hidden'} /></td>
        <td><div className="vb-dash-row-actions"><button className="vb-outline-button" onClick={() => setPhotoFor(c)}>Photo</button><button className="vb-outline-button" onClick={() => { const n = window.prompt('Rename category', c.name); if (n && n.trim()) patch(c, { name: n.trim() }) }}>Rename</button><button className="vb-outline-button" onClick={() => patch(c, { active: !c.active })}>{c.active ? 'Hide' : 'Show'}</button></div></td>
      </tr>)}</tbody></table></div></DashCard>}</Async>
    {photoFor && <CategoryImagePanel category={photoFor} onClose={() => setPhotoFor(null)} onSaved={(msg) => { setPhotoFor(null); announce(msg); res.reload() }} />}
  </>
}

// ---------------- Finance ----------------
const monthStart = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1).toISOString().slice(0, 10) }
export function AdminFinance() {
  const [range, setRange] = useState({ from: '2026-01-01', to: new Date().toISOString().slice(0, 10) })
  const res = useResource<any>(() => api.admin.finance(range), [range.from, range.to])
  return <>
    <DashTitle label="MARKETPLACE ADMIN / FINANCE" title="Finance" description="Paid orders only. Payouts become payable when a shop order is delivered or picked up." />
    <div className="vb-admin-filters">
      <label>From<input type="date" value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} /></label>
      <label>To<input type="date" value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} /></label>
      <button className="vb-outline-button" onClick={() => setRange({ from: monthStart(), to: new Date().toISOString().slice(0, 10) })}>This month</button>
    </div>
    <Async resource={res} skeleton="list">{(f) => <>
      <div className="vb-dash-stats">
        <DashStat label="Gross merchandise value" value={formatCents(f.gmvCents)} detail={`${f.orders} ${f.orders === 1 ? 'order' : 'orders'} · items only`} icon={DollarSign} />
        <DashStat label="Platform fees" value={formatCents(f.feesCents)} detail="VoxBooths revenue" icon={ClipboardList} />
        <DashStat label="Payable to sellers" value={formatCents(f.payableCents)} detail={`${formatCents(f.pendingPayoutCents)} pending delivery${f.labelCostsCents ? ` · after ${formatCents(f.labelCostsCents)} shipping labels` : ''}`} icon={Store} />
        <DashStat label="Refunds" value={formatCents(f.refundsCents)} detail={`Sales tax collected ${formatCents(f.taxCents)}`} icon={Flag} />
      </div>
      <div className="vb-dash-columns">
        <DashCard title="By month">{f.byMonth.length ? <div className="vb-bars">{f.byMonth.map((m: any) => { const max = Math.max(...f.byMonth.map((x: any) => x.salesCents)) || 1; return <div key={m.month} className="vb-bar-row"><span>{m.month}</span><div className="vb-bar-track"><div className="vb-bar-fill" style={{ width: `${Math.max(2, (m.salesCents / max) * 100)}%` }} /></div><b>{formatCents(m.salesCents)}</b></div> })}</div> : <DashEmpty title="No sales in this range" description="Change the dates above." />}</DashCard>
        <DashCard title="By shop"><div className="vb-dash-table-wrap"><table className="vb-dash-table"><thead><tr><th>Shop</th><th>Orders</th><th>Sales</th><th>Fees</th><th>Payout</th></tr></thead>
          <tbody>{f.byShop.map((x: any) => <tr key={x.shopId}><td>{x.name}</td><td>{x.orders}</td><td>{formatCents(x.salesCents)}</td><td>{formatCents(x.feesCents)}</td><td>{formatCents(x.payoutCents)}</td></tr>)}</tbody></table></div></DashCard>
      </div>
    </>}</Async>
  </>
}
