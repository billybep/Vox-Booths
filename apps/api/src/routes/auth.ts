import { databaseSqlState, isInvalidResetProof, sharedDatabaseError } from '../lib/database-errors'
import {isEmail,isStrongPassword} from '@voxbazaar/shared'
import {Router,ApiError,fail,invalid,cookie,requireCookieOrigin,type Ctx} from '../lib/http'
import {sql,uid} from '../lib/db'
import {env} from '../lib/env'
import {createRateLimiter} from '../lib/rate-limit'
import {signAccess,rotateRefresh,revokeRefresh,hashPassword,checkPassword,publicUser,requireUser,sessionIdentity} from '../lib/auth'
import {sendMail,mailLayout} from '../lib/services'
import {mail} from '../lib/mail-templates'
import {createCaptchaVerifier,type CaptchaVerifier} from '../lib/turnstile'
const REFRESH='vb_refresh'
let unknownHash:Promise<string>|undefined
const dummyHash=()=>unknownHash??=hashPassword(crypto.randomUUID())
export async function sessionResponse(ctx:Ctx,user:any,token:string,staffToken?:string){
 const identity=await sessionIdentity(token),mobile=ctx.body?.client==='mobile'
 if(!mobile){ctx.setCookie.push(cookie(REFRESH,token,env.refreshTtlSec));if(staffToken)ctx.setCookie.push(cookie('vb_staff',staffToken,8*3600,'/api/admin'))}
 return{user:publicUser(user),accessToken:await signAccess(user.id,identity.session_id),...(mobile?{refreshToken:token,...(staffToken?{staffToken}:{})}:{})}
}
// Per-IP limits on the auth endpoints (10-minute windows). Memory stays bounded even when a botnet rotates
// through many addresses. Per-account lockout after repeated failures is enforced in the database (login_allowed).
export const authLimiter=createRateLimiter({windowMs:600000,maxKeys:100000})
function limit(ctx:Ctx,k:string,max=10){const key=ctx.ip+':'+k;if(!authLimiter.hit(key,max))throw new ApiError(429,'RATE_LIMITED','Too many attempts. Please wait a few minutes and try again.',undefined,{'Retry-After':String(authLimiter.retryAfterSeconds(key))})}
// CAPTCHA (Cloudflare Turnstile) on sign-in and sign-up, off until TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are set.
// Held in an object so tests can swap the verifier. Checked after the per-IP limit and before any database work.
// Held in an object so tests can switch it.
export const passwordReset={enabled:env.passwordResetEnabled===true}
export const authCaptcha:{verifier:CaptchaVerifier}={verifier:createCaptchaVerifier(env.turnstile)}
async function requireCaptcha(ctx:Ctx){
 const outcome=await authCaptcha.verifier.verify(ctx.body?.captchaToken,ctx.ip)
 if(outcome==='failed')throw new ApiError(422,'CAPTCHA_FAILED','Please complete the security check and try again.',[{field:'captchaToken',message:'Complete the security check'}])
}
function secretSafe(handler:(ctx:Ctx)=>unknown){return async(ctx:Ctx)=>{try{return await handler(ctx)}catch(error){
 if(error instanceof ApiError)throw error
 const state=databaseSqlState(error)
 if(state==='23505')fail(409,'ACCOUNT_CONFLICT','An account with those details already exists.')
 console.error(JSON.stringify({event:'auth_database_error',sqlState:state||'unknown'}))
 const shared=sharedDatabaseError(error);if(shared)fail(shared.status,shared.code,shared.message)
 fail(503,'AUTH_UNAVAILABLE','Authentication is temporarily unavailable. Please try again.')
}}}
export function authRoutes(router:Router){
 const r={post:(path:string,handler:(ctx:Ctx)=>unknown)=>router.post(path,secretSafe(handler)),get:(path:string,handler:(ctx:Ctx)=>unknown)=>router.get(path,secretSafe(handler))}
 r.post('/api/auth/register',async ctx=>{
  limit(ctx,'register');await requireCaptcha(ctx);const{fullName,email,password}=ctx.body||{},e=String(email||'').trim().toLowerCase(),details:any[]=[]
  if(!String(fullName||'').trim())details.push({field:'fullName',message:'Enter your name'})
  if(!isEmail(e))details.push({field:'email',message:'Enter a valid email address'})
  if(!isStrongPassword(password))details.push({field:'password',message:'At least 8 characters with a letter and a number'})
  if(details.length)invalid(details)
  if((await sql`select 1 from users where email=${e}`).length)invalid([{field:'email',message:'An account with this email already exists. Sign in instead.'}])
  const passwordHash=await hashPassword(password)
  const created=await sql.begin(async tx=>{const[u]=await tx`insert into users(id,email,password_hash,full_name) values(${uid('usr')},${e},${passwordHash},${String(fullName).trim()}) returning *`;const[session]=await tx`select * from issue_verified_login(${u.id},${passwordHash})`;return{user:u,token:session.refresh_token}})
  sendMail(e,...mail.welcome(created.user.full_name));return sessionResponse(ctx,created.user,created.token)
 })
 r.post('/api/auth/login',async ctx=>{
  limit(ctx,'login',20);await requireCaptcha(ctx);const e=String(ctx.body?.email||'').trim().toLowerCase()
  const[permit]=await sql`select login_allowed(${e}) as allowed`;if(!permit?.allowed)fail(429,'RATE_LIMITED','Too many attempts. Please wait before trying again.')
  const[u]=await sql`select * from users where email=${e}`
  const verified=await checkPassword(String(ctx.body?.password||''),u?.password_hash||await dummyHash())
  if(!verified||!u){await sql`select record_login_failure(${e})`;fail(401,'INVALID_CREDENTIALS','Email or password is incorrect.')}
  if(u.status!=='active')fail(403,'ACCOUNT_DISABLED','This account has been disabled.')
  const[issued]=await sql`select * from issue_verified_login(${u.id},${u.password_hash})`
  if(!issued)fail(401,'INVALID_CREDENTIALS','Sign-in was superseded. Please try again.')
  const result={user_id:u.id,session_token:issued.refresh_token};let staffToken:string|undefined
  if(u.role==='admin'){
   if(!ctx.body?.totp){await revokeRefresh(result.session_token);fail(401,'STAFF_MFA_REQUIRED','Enter your staff authenticator code.')}
   // Revision 8: the database creates an MFA session already bound to this login family.
   const[s]=await sql`select * from open_staff_session(${issued.session_id},${u.id},${String(ctx.body.totp)})`
   if(!s?.session_token){await revokeRefresh(result.session_token);fail(401,'INVALID_MFA','The authenticator code is invalid or expired.')}
   staffToken=s.session_token
  }
  return sessionResponse(ctx,u,result.session_token,staffToken)
 })
 r.post('/api/auth/refresh',async ctx=>{
  const native=!!ctx.body?.refreshToken,token=native?ctx.body.refreshToken:ctx.cookies[REFRESH]
  if(!token)fail(401,'UNAUTHENTICATED','No session');if(!native)requireCookieOrigin(ctx)
  const rotated=await rotateRefresh(token);if(!rotated)fail(401,'UNAUTHENTICATED','Session expired')
  const[u]=await sql`select * from users where id=${rotated!.userId}`;const id=await sessionIdentity(rotated!.token)
  if(!native)ctx.setCookie.push(cookie(REFRESH,rotated!.token,env.refreshTtlSec))
  return{accessToken:await signAccess(u.id,id.session_id),user:publicUser(u),...(native?{refreshToken:rotated!.token}:{})}
 })
 r.post('/api/auth/logout',async ctx=>{
  const native=!!ctx.body?.refreshToken;if(!native||ctx.req.headers.has('origin'))requireCookieOrigin(ctx)
  const token=native?ctx.body.refreshToken:ctx.cookies[REFRESH];if(token)await revokeRefresh(token)
  if(!native){ctx.setCookie.push(cookie(REFRESH,'',0));ctx.setCookie.push(cookie('vb_staff','',0,'/api/admin'))}
  return{signedOut:true}
 })
 r.get('/api/auth/me',ctx=>requireUser(ctx))
 // Public: tells the sign-in pages whether to show the security check, and with which public site key.
 r.get('/api/auth/captcha',()=>({provider:authCaptcha.verifier.enabled?'turnstile':null,siteKey:authCaptcha.verifier.siteKey}))
 // Password-reset emails, off until PASSWORD_RESET_ENABLED=true (the mail worker and Resend must be running).
 // While off: a uniform 503 BEFORE any lookup, token generation or queue write. While on: the database function queues the
 // link (or does nothing for an unknown email or after 3 requests in an hour) and the answer is the same either way.
 r.get('/api/auth/password-reset',()=>({available:passwordReset.enabled}))
 r.post('/api/auth/password-reset',async ctx=>{
  if(!passwordReset.enabled)fail(503,'PASSWORD_RESET_UNAVAILABLE','Password reset is temporarily unavailable. Please try again later.')
  limit(ctx,'reset-request',5);await requireCaptcha(ctx)
  const e=String(ctx.body?.email||'').trim().toLowerCase()
  if(!isEmail(e))invalid([{field:'email',message:'Enter a valid email address'}])
  try{await sql`select request_password_reset(${e})`}
  catch(error){const state=databaseSqlState(error);if(state==='42883'||state==='42501'){console.error(JSON.stringify({event:'password_reset_unavailable',sqlState:state}));fail(503,'PASSWORD_RESET_UNAVAILABLE','Password reset is temporarily unavailable. Please try again later.')}throw error}
  return{requested:true}
 })
 r.post('/api/auth/password-reset/confirm',async ctx=>{
  limit(ctx,'reset-confirm');const{token,password}=ctx.body||{};if(!isStrongPassword(password))invalid([{field:'password',message:'At least 8 characters with a letter and a number'}])
  try{await sql`select complete_password_reset(${String(token||'')},${await hashPassword(password)})`}catch(e:any){if(isInvalidResetProof(e))fail(400,'INVALID_TOKEN','This reset link is invalid or expired.');throw e}
  return{reset:true}
 })
}
