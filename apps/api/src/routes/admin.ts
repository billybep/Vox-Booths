import type { ContractErrors } from '../lib/database-errors'
import { salesInsights } from '../lib/analytics'
import { callContract, STAFF_SESSION_ERRORS } from '../lib/database-contract'
import { currentSessionId } from '../lib/auth'
import { requireCookieOrigin, ApiError } from '../lib/http'
import { isEmail, isStrongPassword, slugify, formatCents, STAFF_ROLE_LABEL, can } from '@voxbazaar/shared'
import { Router, fail, invalid, notFound, type Ctx } from '../lib/http'
import { sql, uid, audit, getSettings, DEFAULT_SETTINGS } from '../lib/db'
import { requirePermission, hashPassword, publicUser } from '../lib/auth'
import { toShop, toProduct, shopSummary } from '../lib/catalog'
import { sendMail, mailLayout } from '../lib/services'
import { env } from '../lib/env'
import { loadOrder } from './orders'
import { mail } from '../lib/mail-templates'
import { refundVendorOrder } from './seller'
import { toReview } from './catalog'
import { mfaRoutes } from './mfa'
import { parseOptionalImage } from '../lib/site-images'
import { boothProfileMissing } from '../lib/seller-onboarding'
import { payoutHoldErrors } from '../lib/payout-hold'
import { featuredScheduleErrors } from '../lib/featured-schedule'
import { LOCATION_REQUIRED, locationMissing } from '../lib/seller-signup'
import { mediaRules } from './site-images'

const SHOP_STATUSES = ['approved', 'rejected', 'suspended', 'pending']
const STAFF_ROLES = ['super_admin', 'support', 'moderator']
const REVIEW_SHOP_ERRORS: ContractErrors = {
  ...STAFF_SESSION_ERRORS,
  '22023:VBX_INVALID': { status: 422, code: 'VALIDATION_ERROR', field: 'status', message: 'Choose a valid status.' },
  '22023:VBX_REASON_REQUIRED': { status: 422, code: 'VALIDATION_ERROR', field: 'reason', message: 'Give a reason of 5–500 characters the seller will see.' },
  'P0002:VBX_NOT_FOUND': { status: 404, code: 'NOT_FOUND', message: 'Shop not found' },
  '55000:VBX_STALE': { status: 409, code: 'CONFLICT', message: 'The verification changed since it was shown. Reload and review it again.' },
}
const STAFF_ACCOUNT_ERRORS: ContractErrors = {
  ...STAFF_SESSION_ERRORS,
  '42501:VBX_SELF_CHANGE': { status: 403, code: 'FORBIDDEN', message: 'You cannot change your own staff role.' },
  '23514:VBX_IS_SELLER': { status: 409, code: 'ACCOUNT_CONFLICT', message: 'Seller accounts cannot be staff. Use a separate staff email.', reason: 'IS_SELLER', detailField: 'email' },
  '23514:VBX_LAST_SUPER_ADMIN': { status: 409, code: 'ACCOUNT_CONFLICT', message: 'Keep at least one active Super Admin.', reason: 'LAST_SUPER_ADMIN', detailField: 'staffRole' },
  '22023:VBX_REASON_REQUIRED': { status: 422, code: 'VALIDATION_ERROR', field: 'reason', message: 'A valid reason (5–500 characters) is required.' },
  '22023:VBX_INVALID': { status: 422, code: 'VALIDATION_ERROR', field: 'staffRole', message: 'Choose a role' },
  'P0002:VBX_NOT_FOUND': { status: 404, code: 'NOT_FOUND', message: 'User not found' },
  '23505:': { status: 409, code: 'EMAIL_TAKEN', message: 'An account with this email already exists.' },
}

// PATCH /api/admin/users keeps its existing 409 for self-change; 401/403/503 follow the staff-session contract (U1).
const USER_CHANGE_ERRORS: ContractErrors = {
  ...STAFF_SESSION_ERRORS,
  '42501:VBX_FORBIDDEN': { status: 403, code: 'FORBIDDEN', message: 'This staff session cannot perform that change.' },
  '42501:VBX_SELF_CHANGE': { status: 409, code: 'ACCOUNT_CONFLICT', message: 'This account change is not allowed.' },
  '23514:VBX_LAST_SUPER_ADMIN': { status: 409, code: 'ACCOUNT_CONFLICT', message: 'This account change is not allowed.' },
  '23514:VBX_IS_SELLER': { status: 409, code: 'ACCOUNT_CONFLICT', message: 'This account change is not allowed.' },
  '22023:VBX_REASON_REQUIRED': { status: 422, code: 'VALIDATION_ERROR', field: 'reason', message: 'A valid reason (5–500 characters) is required.' },
  'P0002:VBX_NOT_FOUND': { status: 404, code: 'NOT_FOUND', message: 'User not found' },
}

/** The caller's staff token, which must be bound to the login session of this access token (as PATCH /api/admin/users). */
async function boundStaffCredential(ctx: Ctx, me: { id: string }) {
  const credential = ctx.req.headers.get('x-staff-token') || ctx.cookies.vb_staff
  if (!ctx.req.headers.has('x-staff-token')) requireCookieOrigin(ctx)
  const sid = await currentSessionId(ctx)
  const [bound] = await sql`select staff_token_bound(${me.id},${sid},${credential || ''}) as valid`
  if (!bound?.valid) fail(401, 'STAFF_REAUTH', 'Staff reauthentication is required.')
  return credential as string
}

export function adminRoutes(r: Router) {
  mfaRoutes(r)
  r.get('/api/admin/stats', async (ctx) => {
    const me = await requirePermission(ctx, 'stats:read')
    const [o] = await sql`select count(*)::int as orders, coalesce(sum(items_cents),0)::int as gmv from orders where payment->>'status' = 'paid'`
    const [f] = await sql`select coalesce(sum(vo.platform_fee_cents),0)::int as fees from vendor_orders vo join orders o on o.id = vo.order_id where o.payment->>'status' = 'paid' and vo.status not in ('cancelled','refunded')`
    const [s] = await sql`select count(*) filter (where status = 'approved')::int as sellers, count(*) filter (where status = 'pending')::int as pending from shops`
    const [p] = await sql`select count(*)::int as n from products p join shops s on s.id = p.shop_id where p.status = 'published' and s.status = 'approved'`
    const [rep] = await sql`select count(*)::int as n from reports where status = 'open'`
    const [u] = await sql`select count(*)::int as n from users where role = 'buyer'`
    const sales = await sql`select vo.items, vo.subtotal_cents, vo.created_at, vo.shop_id, s.name as shop_name from vendor_orders vo join orders o on o.id = vo.order_id join shops s on s.id = vo.shop_id
      where o.payment->>'status' = 'paid' and vo.status not in ('cancelled','refunded') and vo.created_at > now() - interval '60 days'`
    const recent = can(me, 'orders:read') ? await sql`select id from orders order by created_at desc limit 5` : []
    return { sellers: s.sellers, pendingSellers: s.pending, products: p.n, orders: o.orders, gmvCents: o.gmv, feesCents: f.fees, openReports: rep.n, buyers: u.n, insights: salesInsights(sales as any, new Date(), { shops: true }),
      recentOrders: await Promise.all(recent.map(async (x: any) => { const { _accessKey, ...rest } = (await loadOrder(x.id))!; return rest })) }
  })

  // ---------- Sellers & verification ----------
  r.get('/api/admin/sellers', async (ctx) => {
    const me = await requirePermission(ctx, 'sellers:read')
    const status = ctx.query.get('status'), q = (ctx.query.get('q') || '').trim()
    // The approval digest is computed by the database exactly as verification_digest(data); only reviewers receive it.
    const reviewer = can(me, 'sellers:review')
    const rows = await sql`select s.*, v.status as verification_status, v.data as verification_data, pa.status as payout_status, u.email as owner_email, u.full_name as owner_name,
      case when v.status = 'submitted' and v.data is not null then encode(sha256(convert_to(v.data::text, 'UTF8')), 'hex') end as verification_digest
      from shops s join users u on u.id = s.owner_id left join verifications v on v.shop_id = s.id left join payout_accounts pa on pa.shop_id = s.id
      where true ${status ? sql`and s.status = ${status}` : sql``} ${q ? sql`and (s.name ilike ${'%' + q + '%'} or u.email ilike ${'%' + q + '%'})` : sql``}
      order by s.created_at desc`
    return rows.map((s: any) => ({ ...toShop(s), owner: { email: s.owner_email, fullName: s.owner_name }, boothProfileMissing: boothProfileMissing(s),
      verificationDetail: { status: s.verification_status, businessType: s.verification_data?.businessType, businessName: s.verification_data?.businessName, legalName: s.verification_data?.legalName,
        phone: s.verification_data?.phone, city: s.verification_data?.city, state: s.verification_data?.state,
        ...(reviewer ? { digest: s.verification_digest ?? null } : {}) }, payoutStatus: s.payout_status }))
  })
  r.patch('/api/admin/sellers/:id', async (ctx) => {
    const me = await requirePermission(ctx, 'sellers:review')
    const { status, reason = '', featured, verificationDigest } = ctx.body || {}
    // S3 (DB Addendum 1 §A4): only an ABSENT field means "unchanged". A present status must be one of the four values and a
    // present featured must be JSON true/false; null and every other value are refused.
    const hasStatus = status !== undefined, hasFeatured = featured !== undefined
    if (hasStatus && !SHOP_STATUSES.includes(status)) invalid([{ field: 'status', message: 'Invalid status' }])
    if (hasFeatured && typeof featured !== 'boolean') invalid([{ field: 'featured', message: 'Must be true or false' }])
    if (['rejected', 'suspended'].includes(status) && !String(reason).trim()) invalid([{ field: 'reason', message: 'Give a reason the seller will see' }])
    if (verificationDigest != null && !/^[0-9a-f]{64}$/.test(String(verificationDigest))) invalid([{ field: 'verificationDigest', message: 'Reload the seller and review the verification again' }])
    const credential = await boundStaffCredential(ctx, me)
    const [s] = await sql`select s.*, u.email as owner_email from shops s join users u on u.id = s.owner_id where s.id = ${ctx.params.id}`
    if (!s) notFound('Shop')
    // A shop goes public on approval, and buyers must see its city and state (lib/seller-signup.ts).
    if (status === 'approved' && s.status !== 'approved' && locationMissing(s)) throw new ApiError(409, LOCATION_REQUIRED.code, LOCATION_REQUIRED.message)
    if (hasStatus || hasFeatured) {
      // One audited call; the database records the change under the staff session's account (review_shop, 0008).
      await callContract('review_shop_error', REVIEW_SHOP_ERRORS, () => sql`select * from review_shop(${credential}::text, ${s.id}::text,
        ${hasStatus ? status : null}::text, ${String(reason).trim()}::text, ${hasFeatured ? featured : null}::boolean,
        ${status === 'approved' ? verificationDigest ?? null : null}::text)`)
    }
    if (hasStatus) {
      sendMail(s.owner_email, ...mail.shopStatus(s, status, reason))
    }
    const [row] = await sql`select * from shops where id = ${s.id}`
    return toShop(row)
  })

  // ---------- Listings ----------
  r.get('/api/admin/products', async (ctx) => {
    await requirePermission(ctx, 'products:moderate')
    const status = ctx.query.get('status'), q = (ctx.query.get('q') || '').trim()
    const rows = await sql`select p.*, s.slug as s_slug, s.name as s_name, s.city as s_city, s.state as s_state, s.logo as s_logo, s.brand_color as s_brand_color, s.founding as s_founding, s.shipping as s_shipping
      from products p join shops s on s.id = p.shop_id where true ${status ? sql`and p.status = ${status}` : sql``}
      ${q ? sql`and (p.title ilike ${'%' + q + '%'} or s.name ilike ${'%' + q + '%'})` : sql``} order by p.updated_at desc limit 500`
    return rows.map((p: any) => ({ ...toProduct(p), shop: shopSummary({ id: p.shop_id, slug: p.s_slug, name: p.s_name, city: p.s_city, state: p.s_state, logo: p.s_logo, brand_color: p.s_brand_color, founding: p.s_founding, shipping: p.s_shipping }) }))
  })
  r.patch('/api/admin/products/:id', async (ctx) => {
    const me = await requirePermission(ctx, 'products:moderate')
    const { status, reason = '', featured } = ctx.body || {}
    const [p] = await sql`select p.*, u.email as owner_email from products p join shops s on s.id = p.shop_id join users u on u.id = s.owner_id where p.id = ${ctx.params.id}`
    if (!p) notFound('Product')
    if (featured !== undefined) await sql`update products set featured = ${!!featured} where id = ${p.id}`
    if (status) {
      if (!['published', 'removed'].includes(status)) invalid([{ field: 'status', message: 'Invalid status' }])
      if (status === 'removed' && !String(reason).trim()) invalid([{ field: 'reason', message: 'Give a reason the seller will see' }])
      await sql`update products set status = ${status}, moderation_reason = ${String(reason)} where id = ${p.id}`
      if (status === 'removed') sendMail(p.owner_email, ...mail.listingRemoved(p.title, reason))
    }
    await audit(me.email, `Product ${p.title} → ${status || 'updated'}${reason ? ` (${reason})` : ''}`)
    const [row] = await sql`select * from products where id = ${p.id}`
    return toProduct(row)
  })

  // ---------- Orders & refunds ----------
  r.get('/api/admin/orders', async (ctx) => {
    await requirePermission(ctx, 'orders:read')
    const q = (ctx.query.get('q') || '').trim()
    const ids = await sql`select id from orders where true ${q ? sql`and (id ilike ${'%' + q + '%'} or email ilike ${'%' + q + '%'})` : sql``} order by created_at desc limit 200`
    return Promise.all(ids.map(async (x: any) => { const { _accessKey, ...rest } = (await loadOrder(x.id))!; return rest }))
  })
  r.post('/api/admin/orders/:id/refunds', async (ctx) => {
    const me = await requirePermission(ctx, 'orders:refund')
    const { vendorOrderId, amountCents, reason } = ctx.body || {}
    const [vo] = await sql`select * from vendor_orders where id = ${String(vendorOrderId || '')} and order_id = ${ctx.params.id}`
    if (!vo) notFound('Shop order')
    const [{ done }] = await sql`select coalesce(sum(amount_cents),0)::int as done from refunds where vendor_order_id = ${vo.id}`
    const max = vo.subtotal_cents + vo.shipping_cents + vo.tax_cents - done
    if (!Number.isInteger(amountCents) || amountCents < 1 || amountCents > max) invalid([{ field: 'amountCents', message: `Refund must be between $0.01 and ${formatCents(max)}` }])
    if (!String(reason || '').trim()) invalid([{ field: 'reason', message: 'Give a reason' }])
    // The checks above give field-level errors. The refund service re-checks the amount under the order lock and
    // records the refund together with the refunded / partially refunded status.
    await refundVendorOrder(vo, amountCents, String(reason).trim(), me.email)
    const order = await loadOrder(ctx.params.id)
    sendMail(order!.email, ...mail.refundIssued(vo.id, amountCents))
    const { _accessKey, ...rest } = order!
    return rest
  })

  // ---------- Reports & reviews ----------
  r.get('/api/admin/reports', async (ctx) => {
    await requirePermission(ctx, 'reports:manage')
    return (await sql`select * from reports order by created_at desc limit 500`).map((x: any) => ({ id: x.id, targetType: x.target_type, targetId: x.target_id, target: x.target, reason: x.reason, details: x.details, reporter: x.reporter, status: x.status, note: x.note, at: x.created_at }))
  })
  r.patch('/api/admin/reports/:id', async (ctx) => {
    const me = await requirePermission(ctx, 'reports:manage')
    const { status, note = '' } = ctx.body || {}
    if (!['resolved', 'dismissed', 'open'].includes(status)) invalid([{ field: 'status', message: 'Invalid status' }])
    const [x] = await sql`update reports set status = ${status}, note = ${String(note)} where id = ${ctx.params.id} returning *`
    if (!x) notFound('Report')
    await audit(me.email, `Report ${x.id} (${x.target}) → ${status}`)
    return { id: x.id, status: x.status }
  })
  r.get('/api/admin/reviews', async (ctx) => {
    await requirePermission(ctx, 'reports:manage')
    return (await sql`select r.*, p.title as product_title from reviews r join products p on p.id = r.product_id order by r.created_at desc limit 300`).map((x: any) => ({ ...toReview(x), status: x.status }))
  })
  r.patch('/api/admin/reviews/:id', async (ctx) => {
    const me = await requirePermission(ctx, 'reports:manage')
    const status = ctx.body?.status
    if (!['published', 'removed'].includes(status)) invalid([{ field: 'status', message: 'Invalid status' }])
    const [x] = await sql`update reviews set status = ${status} where id = ${ctx.params.id} returning *`
    if (!x) notFound('Review')
    await audit(me.email, `Review ${x.id} → ${status}`)
    return { ...toReview(x), status: x.status }
  })

  // ---------- Users & staff ----------
  r.get('/api/admin/users', async (ctx) => {
    await requirePermission(ctx, 'users:manage')
    const q = (ctx.query.get('q') || '').trim(), role = ctx.query.get('role')
    const rows = await sql`select u.*, s.name as shop_name, (select count(*) from orders o where o.buyer_id = u.id)::int as order_count
      from users u left join shops s on s.id = u.shop_id where true ${role ? sql`and u.role = ${role}` : sql``}
      ${q ? sql`and (u.email ilike ${'%' + q + '%'} or u.full_name ilike ${'%' + q + '%'})` : sql``} order by u.created_at desc limit 300`
    return rows.map((u: any) => ({ ...publicUser(u), shopName: u.shop_name, orderCount: u.order_count, createdAt: u.created_at }))
  })
  r.patch('/api/admin/users/:id', async (ctx) => {
    const me = await requirePermission(ctx, 'users:manage')
    const { status, staffRole, reason } = ctx.body || {}
    const credential = ctx.req.headers.get('x-staff-token') || ctx.cookies.vb_staff
    if (!ctx.req.headers.has('x-staff-token')) requireCookieOrigin(ctx)
    const sid = await currentSessionId(ctx)
    const [bound] = await sql`select staff_token_bound(${me.id},${sid},${credential || ''}) as valid`
    if (!bound?.valid) fail(401,'STAFF_REAUTH','Staff reauthentication is required.')
    if (staffRole !== undefined) await requirePermission(ctx, 'staff:manage')
    if (status !== undefined && !['active','disabled'].includes(status)) invalid([{field:'status',message:'Invalid status'}])
    if (staffRole !== undefined && staffRole !== null && !['super_admin','support','moderator'].includes(staffRole)) invalid([{field:'staffRole',message:'Invalid staff role'}])
    // D4/T2: a staff role is never set on a disabled account, even in the same request that re-enables it. Removing staff access stays allowed.
    if (staffRole) {
      const [account] = await sql`select status from users where id = ${ctx.params.id}`
      if (account && account.status !== 'active') fail(409, 'ACCOUNT_CONFLICT', 'This account is disabled. Re-enable it in Users before giving it staff access.',
        [{ field: 'staffRole', message: 'This account is disabled.', reason: 'ACCOUNT_DISABLED' }])
    }
    const target = staffRole !== undefined ? 'staffRole' : 'status'
    const errors: ContractErrors = {
      ...USER_CHANGE_ERRORS,
      '22023:VBX_INVALID': { status: 422, code: 'VALIDATION_ERROR', field: target, message: staffRole !== undefined ? 'Invalid staff role' : 'Invalid status' },
      // Same code, status and message as before; details[].reason lets clients tell the two conflicts apart.
      '23514:VBX_IS_SELLER': { ...USER_CHANGE_ERRORS['23514:VBX_IS_SELLER'], reason: 'IS_SELLER', detailField: target },
      '23514:VBX_LAST_SUPER_ADMIN': { ...USER_CHANGE_ERRORS['23514:VBX_LAST_SUPER_ADMIN'], reason: 'LAST_SUPER_ADMIN', detailField: target },
    }
    const { user, enrollmentToken } = await callContract('user_change_error', errors, () => sql.begin(async tx => {
      if (status !== undefined) await tx`select set_user_status(${credential},${ctx.params.id},${status},${String(reason || '')})`
      // set_staff_role issues an enrollment token when a non-enrolled account becomes staff (Super Admin only: staff:manage).
      const [role] = staffRole !== undefined ? await tx`select enrollment_token from set_staff_role(${credential},${ctx.params.id},${staffRole},${String(reason || '')})` : []
      const [u] = await tx`select * from users where id=${ctx.params.id}`; if (!u) notFound('User')
      return { user: publicUser(u), enrollmentToken: (role?.enrollment_token as string | null) || null }
    }))
    // Same one-time handling as POST /api/admin/staff: this response only, never cached, mailed or logged.
    if (enrollmentToken) ctx.noStore = true
    return { ...user, ...(enrollmentToken ? { enrollmentToken } : {}) }
  })
  r.post('/api/admin/staff', async (ctx) => {
    const me = await requirePermission(ctx, 'staff:manage')
    const { email, fullName, staffRole, password, reason } = ctx.body || {}
    const e = String(email || '').trim().toLowerCase(), details: any[] = []
    if (!isEmail(e)) details.push({ field: 'email', message: 'Enter a valid email' })
    if (!STAFF_ROLES.includes(staffRole)) details.push({ field: 'staffRole', message: 'Choose a role' })
    const credential = await boundStaffCredential(ctx, me)
    const [existing] = await sql`select id, role, status from users where email = ${e}`
    if (existing?.role === 'seller') details.push({ field: 'email', message: 'This email belongs to a seller. Use a separate staff email.' })
    if (existing) {
      const why = String(reason || '').trim()
      if (why.length < 5 || why.length > 500) details.push({ field: 'reason', message: 'A valid reason (5–500 characters) is required.' })
    } else {
      if (!String(fullName || '').trim()) details.push({ field: 'fullName', message: 'Enter a name' })
      if (!isStrongPassword(password)) details.push({ field: 'password', message: 'Temporary password: 8+ characters with a letter and a number' })
    }
    if (details.length) invalid(details)
    // T2: set_staff_role never re-enables an account, so promoting a disabled one is refused here instead of half-applied.
    if (existing && existing.status !== 'active') fail(409, 'ACCOUNT_CONFLICT', 'This account is disabled. Re-enable it in Users before giving it staff access.',
      [{ field: 'email', message: 'This account is disabled.', reason: 'ACCOUNT_DISABLED' }])
    // Both functions audit under the staff session's account.
    const [created] = await callContract('staff_account_error', STAFF_ACCOUNT_ERRORS, async () => existing
      ? sql`select user_id, enrollment_token from set_staff_role(${credential}::text, ${existing.id}::text, ${staffRole}::text, ${String(reason).trim()}::text)`
      : sql`select user_id, enrollment_token from create_staff_user(${credential}::text, ${uid('usr')}::text, ${e}::text,
          ${await hashPassword(password)}::text, ${String(fullName).trim()}::text, ${staffRole}::text)`)
    const [u] = await sql`select * from users where id = ${created.user_id}`
    // T6: Marketplace Admin needs a second factor; the enrollment token is handed over privately, never by this mail.
    sendMail(e, ...mail.staffWelcome(staffRole, !!existing))
    // A single-use, 72-hour credential: returned to the Super Admin in this response only, for out-of-band handover.
    // No delivery contract exists (the mail outbox accepts only password_reset), so it is never mailed or logged.
    if (created.enrollment_token) ctx.noStore = true
    return { ...publicUser(u), ...(created.enrollment_token ? { enrollmentToken: created.enrollment_token as string } : {}) }
  })

  // ---------- Categories ----------
  r.get('/api/admin/categories', async (ctx) => {
    await requirePermission(ctx, 'categories:manage')
    return (await sql`select c.*, (select count(*) from products p where p.category = c.slug)::int as product_count from categories c order by position, name`)
      .map((c: any) => ({ slug: c.slug, name: c.name, image: c.image, position: c.position, active: c.active, productCount: c.product_count }))
  })
  r.post('/api/admin/categories', async (ctx) => {
    const me = await requirePermission(ctx, 'categories:manage')
    const name = String(ctx.body?.name || '').trim(), slug = slugify(ctx.body?.slug || name)
    if (!name || !slug) invalid([{ field: 'name', message: 'Enter a category name' }])
    if (/food|edible|snack|bakery/i.test(name)) invalid([{ field: 'name', message: 'Food categories are not accepted at launch (see Prohibited Items).' }])
    if ((await sql`select 1 from categories where slug = ${slug}`).length) invalid([{ field: 'name', message: 'This category already exists' }])
    const image = parseOptionalImage('image', ctx.body?.image, '', mediaRules())
    if (image.details.length) invalid(image.details)
    const [{ n }] = await sql`select coalesce(max(position), -1)::int + 1 as n from categories`
    await sql`insert into categories (slug, name, image, position) values (${slug}, ${name}, ${image.value ?? ''}, ${n})`
    await audit(me.email, `Category added: ${name}`)
    return { slug, name, image: image.value ?? '', position: n, active: true, productCount: 0 }
  })
  r.patch('/api/admin/categories/:slug', async (ctx) => {
    const me = await requirePermission(ctx, 'categories:manage')
    const [c] = await sql`select * from categories where slug = ${ctx.params.slug}`
    if (!c) notFound('Category')
    const b = ctx.body || {}
    // Category tile photo: our own upload, empty (neutral placeholder), or the one it already has.
    const image = parseOptionalImage('image', b.image, c.image, mediaRules())
    if (image.details.length) invalid(image.details)
    const [row] = await sql`update categories set name = ${b.name !== undefined ? String(b.name).trim() || c.name : c.name}, image = ${image.value ?? c.image},
      position = ${Number.isInteger(b.position) ? b.position : c.position}, active = ${b.active ?? c.active} where slug = ${c.slug} returning *`
    await audit(me.email, b.image !== undefined && image.value !== c.image ? `Category image ${image.value ? 'replaced' : 'removed'}: ${row.name}` : `Category updated: ${row.name}`)
    return { slug: row.slug, name: row.name, image: row.image, position: row.position, active: row.active }
  })

  // ---------- Finance ----------
  r.get('/api/admin/finance', async (ctx) => {
    await requirePermission(ctx, 'finance:read')
    const from = ctx.query.get('from') || '2000-01-01', to = ctx.query.get('to') || '2100-01-01'
    const [t] = await sql`select coalesce(sum(vo.subtotal_cents),0)::int as gmv, coalesce(sum(vo.shipping_cents),0)::int as shipping, coalesce(sum(vo.tax_cents),0)::int as tax,
        coalesce(sum(vo.platform_fee_cents) filter (where vo.status not in ('cancelled','refunded')),0)::int as fees,
        coalesce(sum(vo.payout_cents - coalesce((to_jsonb(vo)->>'label_cost_cents')::int, 0)) filter (where vo.status in ('delivered','picked_up')),0)::int as payable,
        coalesce(sum(vo.payout_cents - coalesce((to_jsonb(vo)->>'label_cost_cents')::int, 0)) filter (where vo.status in ('awaiting_shipment','shipped','preparing_pickup','ready_for_pickup')),0)::int as pending,
        coalesce(sum(coalesce((to_jsonb(vo)->>'label_cost_cents')::int, 0)) filter (where vo.status not in ('cancelled','refunded')),0)::int as labels,
        count(distinct o.id)::int as orders
      from vendor_orders vo join orders o on o.id = vo.order_id where o.payment->>'status' = 'paid' and o.created_at >= ${from} and o.created_at < ${to}::date + 1`
    const [rf] = await sql`select coalesce(sum(amount_cents),0)::int as refunds from refunds where created_at >= ${from} and created_at < ${to}::date + 1`
    const byShop = await sql`select s.id, s.name, count(*)::int as orders, sum(vo.subtotal_cents)::int as sales, sum(vo.platform_fee_cents)::int as fees, sum(vo.payout_cents)::int as payout
      from vendor_orders vo join orders o on o.id = vo.order_id join shops s on s.id = vo.shop_id
      where o.payment->>'status' = 'paid' and vo.status not in ('cancelled','refunded') and o.created_at >= ${from} and o.created_at < ${to}::date + 1
      group by s.id, s.name order by sales desc`
    const byMonth = await sql`select to_char(date_trunc('month', o.created_at), 'YYYY-MM') as month, sum(vo.subtotal_cents)::int as sales, sum(vo.platform_fee_cents)::int as fees
      from vendor_orders vo join orders o on o.id = vo.order_id where o.payment->>'status' = 'paid' and vo.status not in ('cancelled','refunded')
      and o.created_at >= ${from} and o.created_at < ${to}::date + 1 group by 1 order by 1`
    return { gmvCents: t.gmv, shippingCents: t.shipping, taxCents: t.tax, feesCents: t.fees, payableCents: t.payable, pendingPayoutCents: t.pending, labelCostsCents: t.labels, refundsCents: rf.refunds, orders: t.orders,
      byShop: byShop.map((x: any) => ({ shopId: x.id, name: x.name, orders: x.orders, salesCents: x.sales, feesCents: x.fees, payoutCents: x.payout })),
      byMonth: byMonth.map((x: any) => ({ month: x.month, salesCents: x.sales, feesCents: x.fees })) }
  })

  // ---------- Settings ----------
  r.get('/api/admin/settings', async (ctx) => { await requirePermission(ctx, 'settings:manage'); return getSettings() })
  r.put('/api/admin/settings', async (ctx) => {
    const me = await requirePermission(ctx, 'settings:manage')
    const b = ctx.body || {}, details: any[] = []
    if (b.platformFeeRate !== undefined && !(typeof b.platformFeeRate === 'number' && b.platformFeeRate >= 0 && b.platformFeeRate <= 0.3)) details.push({ field: 'platformFeeRate', message: 'Fee must be between 0% and 30%' })
    if (b.foundingQuota !== undefined && !(Number.isInteger(b.foundingQuota) && b.foundingQuota >= 0)) details.push({ field: 'foundingQuota', message: 'Enter a whole number' })
    if (b.payoutHold !== undefined) details.push(...payoutHoldErrors(b.payoutHold))
    if (b.featuredSchedule !== undefined) details.push(...featuredScheduleErrors(b.featuredSchedule))
    if (details.length) invalid(details)
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (b[key] === undefined) continue
      await sql`insert into settings (key, value) values (${key}, ${JSON.stringify(b[key])}::text::jsonb) on conflict (key) do update set value = excluded.value`
    }
    await audit(me.email, `Settings updated: ${Object.keys(b).join(', ')}`)
    return getSettings()
  })

  r.get('/api/admin/audit', async (ctx) => {
    await requirePermission(ctx, 'audit:read')
    return (await sql`select * from audit_log order by id desc limit 500`).map((a: any) => ({ id: String(a.id), at: a.at, actor: a.actor, action: a.action }))
  })
}
