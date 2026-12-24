import {env} from './env'
import {fail} from './http'
import {requirePaymentSafety} from './payment-policy'
import {stripe,type StripeRequestOptions} from './services'
import {STRIPE_API_VERSION} from './stripe-test-config'
import {assertShopAccess} from './shop-policy'
import {createRateLimiter,type RateLimiter} from './rate-limit'
import {connectStore,type ConnectStore,type ConnectContext} from './connect-store'
import {clearBlock} from './connect-clear-policy'
import {CONNECT_LEASE_MS,CONNECT_ACCOUNTS_PATH,CONNECT_ACCOUNT_LINKS_PATH,CONNECT_STATUS_INCLUDE,canonical,connectHash,connectKey,connectParams,validConnectCreation,connectAccountId,connectAccountMatches,connectAccountStatus,connectStatusReadable,validConnectLink,setProviderError,type ConnectOperation} from './connect-policy'
import {creationPermitted,dispatchProvenAbsent,connectFailure,CONNECT_REPLAY_MS,CONNECT_SEARCH_PAGES,CONNECT_SEARCH_PAGE_SIZE,CONNECT_SEARCH_TIMEOUT_MS,type ConnectFailure} from './connect-recovery-policy'

export interface ConnectActor {id:string;email:string}
const review=():never=>fail(409,'CONNECT_RECONCILIATION_REQUIRED','Connect setup requires review before another account request can be sent.')
const busy=():never=>fail(409,'CONNECT_SETUP_IN_PROGRESS','Connect setup is being processed. Try again shortly.')
class ScanReview extends Error {
 constructor(public safeCode:string,public response?:unknown){super(safeCode)}
}
/** The query of an Accounts v2 list page, read back from Stripe's next_page_url. Only that list's own path is followed. */
function nextAccountPage(url:unknown):Record<string,string>|null{
 if(typeof url!=='string'||url.length>4096)return null
 try{
  const u=new URL(url,'https://api.stripe.com')
  if(u.origin!=='https://api.stripe.com'||u.pathname!==CONNECT_ACCOUNTS_PATH||u.hash||u.username||u.password)return null
  const query:Record<string,string>={}
  for(const [k,v] of u.searchParams){if(!/^[a-z_]+(?:\[\d+\])?$/.test(k)||k in query)return null;query[k]=v}
  return Object.keys(query).length?query:null
 }catch{return null}
}
/** Reads every page of an Accounts v2 list, at most CONNECT_SEARCH_PAGES, and hands each account to `visit`. Returns the last
 *  page. A malformed page or cursor, or a list longer than the page limit, throws: an incomplete read is never zero matches. */
async function scanAccounts(request:typeof stripe,identity:NonNullable<StripeRequestOptions['connectIdentity']>,query:Record<string,unknown>,visit:(a:any)=>void){
 const seen=new Set<string>(),cursors=new Set<string>()
 for(let page=0;page<CONNECT_SEARCH_PAGES;page++){
  const list=await request(CONNECT_ACCOUNTS_PATH,query,'GET',{timeoutMs:CONNECT_SEARCH_TIMEOUT_MS,connectIdentity:identity})
  if(!Array.isArray(list?.data)||list.data.length>CONNECT_SEARCH_PAGE_SIZE||!(list.next_page_url==null||typeof list.next_page_url==='string'))throw new ScanReview('INVALID_ACCOUNT_LIST',list)
  for(const a of list.data){
   if(!connectAccountId(a?.id)||seen.has(a.id)||a?.object!=='v2.core.account'||typeof a.created!=='string'||!Number.isFinite(Date.parse(a.created)))
    throw new ScanReview('ACCOUNT_SEARCH_INCONSISTENT',list)
   seen.add(a.id);visit(a)
  }
  if(list.next_page_url==null)return list
  const next=nextAccountPage(list.next_page_url),cursor=next&&JSON.stringify(canonical(next))
  if(!next||!cursor||cursors.has(cursor))throw new ScanReview('INVALID_ACCOUNT_CURSOR',list)
  cursors.add(cursor);query=next
 }
 throw new ScanReview('ACCOUNT_SEARCH_INCOMPLETE')
}
export function createConnectOnboarding(store:ConnectStore=connectStore,request:typeof stripe=stripe,limiter:RateLimiter=createRateLimiter({windowMs:60_000})){
 const authorize=(c:ConnectContext,actor:ConnectActor)=>{
  if(!c.shop||!c.payout||c.shop.owner_id!==actor.id)fail(403,'FORBIDDEN','This shop is not available to this account.')
  assertShopAccess(c.shop.status,'payouts')
 }
 const verify=(op:ConnectOperation)=>{
  if(op.platform_account_id!==env.stripeTestAccountId||op.api_version!==STRIPE_API_VERSION||op.request_sha256!==connectHash(op.request_parameters)||
   op.request_parameters?.metadata?.shop_id!==op.shop_id||!validConnectCreation(op.request_parameters,op.operation_key))review()
 }
 async function ready(){
  requirePaymentSafety()
  if(env.connectOnboardingSafetyEnabled!==true)fail(503,'CONNECT_ONBOARDING_SAFETY_DISABLED','Connect onboarding safety is not activated.')
  if(!await store.ready())fail(503,'CONNECT_ONBOARDING_SCHEMA_REQUIRED','Connect onboarding requires verified database readiness.')
 }
 async function hold(shopId:string,token:string,failure:ConnectFailure,response?:unknown){
  await store.transaction(shopId,async c=>{
   const op=c.operation
   if(!op||op.claim_token!==token||op.state!=='in_flight')return
   op.state=failure.outcome==='not_sent'?'not_sent':'needs_reconciliation'
   op.claim_token=null;op.lease_expires_at=null
   op.last_request_outcome=failure.outcome;op.retry_policy=op.retry_policy==='review'?'review':failure.policy;op.provider_http_status=failure.httpStatus
   op.next_attempt_at=new Date(c.at+failure.delayMs).toISOString();op.last_error_code=failure.code
   op.response_sha256=response==null?null:connectHash(response)
   op.candidate_account_id=connectAccountId((response as any)?.id)?(response as any).id:null
   setProviderError(op,failure.providerError)
   await c.save(op);await c.audit('Connect setup for '+shopId+': '+failure.code+(failure.providerError?.requestId?' ('+failure.providerError.requestId+')':''))
  })
 }
 async function evidence(shopId:string,code:string,response:unknown){
  await store.transaction(shopId,async c=>{
   if(c.operation){c.operation.last_error_code=code;c.operation.response_sha256=connectHash(response);await c.save(c.operation)}
   await c.audit('Connect setup for '+shopId+': '+code)
  })
 }
 async function bind(shopId:string,token:string,account:any){
  return store.transaction(shopId,async c=>{
   const op=c.operation
   if(!op||op.state!=='in_flight'||op.claim_token!==token||op.retry_policy==='review')return false
   verify(op)
   if(!connectAccountMatches(account,shopId,op.operation_key)||c.payout.stripe_account_id&&c.payout.stripe_account_id!==account.id)return false
   if(!await c.accountAvailable(account.id)){
    op.state='needs_reconciliation';op.claim_token=null;op.lease_expires_at=null;op.retry_policy='review'
    op.last_error_code='ACCOUNT_ALREADY_ASSOCIATED';op.response_sha256=connectHash(account)
    await c.save(op);await c.audit('Connect setup for '+shopId+': ACCOUNT_ALREADY_ASSOCIATED');return false
   }
   op.state='linked';op.linked_account_id=account.id;op.candidate_account_id=account.id;op.claim_token=null;op.lease_expires_at=null
   op.next_attempt_at=null;op.last_request_outcome='response';op.provider_http_status=200;op.last_error_code=null;op.response_sha256=connectHash(account);setProviderError(op,null)
   await c.save(op);await c.bind(account.id);await c.audit('Connect account linked for '+shopId)
   return true
  })
 }
 async function attest(op:ConnectOperation|null){
  // Credential rotation is allowed only if the real platform identity remains the stored one.
  requirePaymentSafety()
  const identity={platformAccountId:op?.platform_account_id||env.stripeTestAccountId,apiVersion:op?.api_version||STRIPE_API_VERSION,credentialDigest:env.stripeTestCredentialDigest}
  const account=await request('/account',{},'GET',{connectIdentity:identity})
  if(account?.object!=='account'||account.id!==identity.platformAccountId)throw new ScanReview('PLATFORM_IDENTITY_MISMATCH',account)
  return identity
 }
 async function reconcile(op:ConnectOperation,at:number,identity:NonNullable<StripeRequestOptions['connectIdentity']>){
  const first=Date.parse(op.first_dispatch_at||op.first_attempt_at||'')
  if(!Number.isFinite(first)||first>at+60_000)throw new ScanReview('ACCOUNT_SEARCH_CLOCK_REVIEW')
  // Accounts v2 lists have no creation-time filter, so every recipient account is read, page by page. An incomplete scan
  // is never equivalent to zero matches, and never permits POST replay.
  const found:any[]=[]
  const last=await scanAccounts(request,identity,{limit:CONNECT_SEARCH_PAGE_SIZE,applied_configurations:['recipient']},a=>{
   if(a.metadata?.connect_operation_key===op.operation_key){
    if(!connectAccountMatches(a,op.shop_id,op.operation_key))throw new ScanReview('ACCOUNT_IDENTITY_MISMATCH',a)
    found.push(a)
   }
  })
  if(found.length>1)throw new ScanReview('ACCOUNT_NOT_UNIQUELY_CONFIRMED',last)
  return found[0]||null
 }
 async function start(shopId:string,actor:ConnectActor){
  await ready()
  if(!limiter.hit(actor.id+':'+shopId,30))fail(429,'CONNECT_RATE_LIMITED','Too many setup requests. Wait a minute and retry.')
  const work=await store.transaction(shopId,async c=>{
   authorize(c,actor)
   if(c.operation?.retry_policy==='review')review()
   if(c.payout.stripe_account_id){
    if(!connectAccountId(c.payout.stripe_account_id))review()
    if(c.operation){verify(c.operation);if(c.operation.state!=='linked'||c.operation.linked_account_id!==c.payout.stripe_account_id)review()}
    return {account:c.payout.stripe_account_id as string,op:c.operation,mode:'bound' as const,at:c.at}
   }
   let op=c.operation
   if(!op){
    const key=connectKey(crypto.randomUUID()),params=connectParams(c.shop,actor,key,env.webUrl),at=new Date(c.at).toISOString()
    if(!validConnectCreation(params,key))review()
    op={shop_id:shopId,operation_key:key,platform_account_id:env.stripeTestAccountId,api_version:STRIPE_API_VERSION,request_parameters:params,request_sha256:connectHash(params),
     state:'prepared',attempt_count:0,first_attempt_at:null,lease_expires_at:null,claim_token:null,linked_account_id:null,candidate_account_id:null,
     first_dispatch_at:null,dispatch_state:'never_dispatched',last_error_code:null,response_sha256:null,created_at:at,updated_at:at,last_request_outcome:null,retry_policy:'replay',provider_http_status:null,next_attempt_at:null}
    await c.insert(op)
   }
   verify(op)
   if(op.state==='linked'||op.state==='rejected'||op.retry_policy==='review')review() // Legacy terminal rejections need explicit owner resolution.
   if(op.state==='in_flight'&&Date.parse(op.lease_expires_at||'')>c.at)busy()
   if(Date.parse(op.next_attempt_at||'')>c.at)fail(409,'CONNECT_RETRY_LATER','Connect setup is waiting before retry. Try again shortly.')
   const mode=op.state==='prepared'&&op.attempt_count===0?'send' as const:'reconcile' as const
   if(mode==='send'&&op.first_attempt_at!==null)review()
   op.state='in_flight';op.claim_token=crypto.randomUUID();op.lease_expires_at=new Date(c.at+CONNECT_LEASE_MS).toISOString()
   op.first_attempt_at??=new Date(c.at).toISOString();op.attempt_count++;await c.save(op)
   return {op,token:op.claim_token,mode,at:c.at}
  })
  let accountId:string,identity:NonNullable<StripeRequestOptions['connectIdentity']>
  if(work.mode==='bound'){
   accountId=work.account
   try{identity=await attest(work.op)}catch{return fail(502,'CONNECT_ACCOUNT_UNAVAILABLE','Connect platform identity could not be verified. Retry later.')}
  }else{
   const op=work.op!
   let creationInvoked=false,account:any
   try{
    identity=await attest(op)
    account=work.mode==='reconcile'&&!dispatchProvenAbsent(op)?await reconcile(op,work.at,identity):null
    if(!account){
     const fenceMonotonicAt=performance.now()
     const dispatch=await store.transaction(shopId,async c=>{
      authorize(c,actor);const current=c.operation
      if(!current||current.state!=='in_flight'||current.claim_token!==work.token||Date.parse(current.lease_expires_at||'')<=c.at)return busy()
      verify(current)
      if(current.retry_policy!=='replay'||!creationPermitted(current,c.at))throw new ScanReview('REPLAY_WINDOW_OR_POLICY_REVIEW')
      return {parameters:canonical(current.request_parameters),window:{databaseAt:c.at,monotonicAt:fenceMonotonicAt,leaseExpiresAt:Date.parse(current.lease_expires_at!),
       replayExpiresAt:dispatchProvenAbsent(current)?Date.parse(current.lease_expires_at!):Date.parse(current.first_dispatch_at!)+CONNECT_REPLAY_MS}}
     })
     creationInvoked=true
     account=await request(CONNECT_ACCOUNTS_PATH,dispatch.parameters,'POST',{idempotencyKey:op.operation_key,connectIdentity:identity,connectDispatch:dispatch.window,
      beforeConnectDispatch:async()=>{
       const anchor=performance.now()
       return store.transaction(shopId,async c=>{
        authorize(c,actor);const current=c.operation
        if(!current||current.state!=='in_flight'||current.claim_token!==work.token||Date.parse(current.lease_expires_at||'')<=c.at)return busy()
        verify(current)
        if(current.retry_policy!=='replay'||!creationPermitted(current,c.at))throw new ScanReview('REPLAY_WINDOW_OR_POLICY_REVIEW')
        // Called by the transport only after synchronous preflight. Commit intent before POST.
        if(dispatchProvenAbsent(current)){current.dispatch_state='possible';await c.save(current)}
        if(!current.first_dispatch_at)throw new ScanReview('DISPATCH_EVIDENCE_REQUIRED')
        return {databaseAt:c.at,monotonicAt:anchor,leaseExpiresAt:Date.parse(current.lease_expires_at!),replayExpiresAt:Date.parse(current.first_dispatch_at)+CONNECT_REPLAY_MS}
       })
      }})
    }
    if(!connectAccountMatches(account,shopId,op.operation_key))throw new ScanReview('ACCOUNT_RESPONSE_MISMATCH',account)
   }catch(e:any){
    let failure=connectFailure(e,op.attempt_count)
    if(!creationInvoked)failure.outcome='not_sent' // Latest creation attempt only; prior uncertainty is not erased.
    if(e instanceof ScanReview)failure={...failure,policy:'review',code:e.safeCode}
    await hold(shopId,work.token!,failure,e instanceof ScanReview?e.response:undefined)
    return review()
   }
   if(!await bind(shopId,work.token!,account))return review()
   accountId=account.id
  }
  let current:any
  try{current=await request(CONNECT_ACCOUNTS_PATH+'/'+accountId,{include:[...CONNECT_STATUS_INCLUDE]},'GET',{connectIdentity:identity})}catch{return fail(502,'CONNECT_ACCOUNT_UNAVAILABLE','Connect account status could not be verified. Retry later.')}
  if(current?.id!==accountId||!connectAccountMatches(current,shopId,work.op?.operation_key)||!connectStatusReadable(current)){await evidence(shopId,'CURRENT_ACCOUNT_MISMATCH',current);return review()}
  await store.transaction(shopId,async c=>{authorize(c,actor);if(c.payout.stripe_account_id!==accountId)review();await c.status(connectAccountStatus(current))})
  const link=await request(CONNECT_ACCOUNT_LINKS_PATH,{account:accountId,use_case:{type:'account_onboarding',account_onboarding:{refresh_url:env.webUrl+'/studio/payouts?refresh=1',return_url:env.webUrl+'/studio/payouts?return=1'}}},'POST',{idempotencyKey:'vb-connect-link-'+crypto.randomUUID(),connectIdentity:identity})
  const linkValid=await store.transaction(shopId,async c=>{
   authorize(c,actor);if(c.payout.stripe_account_id!==accountId)review()
   if(!validConnectLink(link,accountId,c.at)){if(c.operation){c.operation.last_error_code='INVALID_ACCOUNT_LINK';c.operation.response_sha256=connectHash(link);await c.save(c.operation)}return false}
   return true
  })
  if(!linkValid)fail(502,'CONNECT_LINK_UNAVAILABLE','Connect setup link could not be verified. Retry setup.')
  return {url:link.url}
 }
 /** A seller back from Stripe reads GET /api/seller/payouts. A linked account that is still onboarding is read again
  *  from Stripe (read-only, rate limited) so the page shows its current status. Any failure keeps the stored status. */
 async function refresh(shopId:string,actor:ConnectActor):Promise<'active'|'onboarding'|null>{
  try{
   requirePaymentSafety()
   if(env.connectOnboardingSafetyEnabled!==true||!limiter.hit('refresh:'+actor.id+':'+shopId,12)||!await store.ready())return null
   const bound=await store.transaction(shopId,async c=>{
    authorize(c,actor);const id=c.payout.stripe_account_id,op=c.operation
    if(c.payout.status!=='onboarding'||!connectAccountId(id)||!op||op.state!=='linked'||op.linked_account_id!==id)return null
    verify(op)
    return {id,key:op.operation_key,identity:{platformAccountId:op.platform_account_id,apiVersion:op.api_version,credentialDigest:env.stripeTestCredentialDigest}}
   })
   if(!bound)return null
   const current=await request(CONNECT_ACCOUNTS_PATH+'/'+bound.id,{include:[...CONNECT_STATUS_INCLUDE]},'GET',{timeoutMs:4000,connectIdentity:bound.identity})
   if(current?.id!==bound.id||!connectAccountMatches(current,shopId,bound.key)||!connectStatusReadable(current))return null
   const status=connectAccountStatus(current)
   return await store.transaction(shopId,async c=>{
    authorize(c,actor)
    if(c.payout.stripe_account_id!==bound.id||c.payout.status!=='onboarding')return null
    if(status!=='onboarding')await c.status(status)
    return status
   })
  }catch{return null}
 }
 /** Marketplace Admin clears a setup that Stripe refused (migration 0026). Stripe saves nothing for a refused request; the
  *  connected accounts are still read first, and the setup is cleared only when none carries this shop's key or id. The
  *  database checks the same rule again under lock. The seller then starts payout setup again with a new key. */
 async function clear(shopId:string,admin:{id:string},reason:string|null){
  await ready()
  if(!store.clearReady||!await store.clearReady())fail(503,'CONNECT_CLEAR_SCHEMA_REQUIRED','Clearing a payout setup needs database update 0026.')
  if(!limiter.hit('clear:'+admin.id,10))fail(429,'CONNECT_RATE_LIMITED','Too many requests. Wait a minute and retry.')
  const read=await store.transaction(shopId,async c=>{
   if(!c.shop||!c.payout)fail(404,'NOT_FOUND','Shop not found.')
   const block=clearBlock(c.operation,c.payout)
   if(block)fail(409,'CONNECT_CLEAR_NOT_ALLOWED',block)
   if(c.operation!.platform_account_id!==env.stripeTestAccountId)fail(409,'CONNECT_CLEAR_NOT_ALLOWED','This setup was made on a different Stripe account.')
   return {key:c.operation!.operation_key}
  })
  const identity={platformAccountId:env.stripeTestAccountId,apiVersion:STRIPE_API_VERSION,credentialDigest:env.stripeTestCredentialDigest}
  const found:string[]=[]
  try{
   const account=await request('/account',{},'GET',{connectIdentity:identity})
   if(account?.object!=='account'||account.id!==identity.platformAccountId)throw new ScanReview('PLATFORM_IDENTITY_MISMATCH')
   await scanAccounts(request,identity,{limit:CONNECT_SEARCH_PAGE_SIZE,applied_configurations:['recipient']},a=>{
    if(a.metadata?.shop_id===shopId||a.metadata?.connect_operation_key===read.key)found.push(a.id)
   })
  }catch{
   return fail(502,'CONNECT_CLEAR_CHECK_FAILED','Stripe could not be checked completely, so nothing was cleared. Check Connected accounts in Stripe, then try again.')
  }
  if(found.length)fail(409,'CONNECT_CLEAR_ACCOUNT_FOUND','Stripe already has an account for this shop ('+found.join(', ')+'), so the setup was not cleared.')
  return store.transaction(shopId,async c=>{
   const op=c.operation
   if(!op||op.operation_key!==read.key||clearBlock(op,c.payout)||!c.rearm||!c.ownerEmail)return fail(409,'CONNECT_CLEAR_NOT_ALLOWED','The setup changed meanwhile. Refresh and check again.')
   const email=await c.ownerEmail()
   if(!email)return fail(409,'CONNECT_CLEAR_NOT_ALLOWED','The shop owner has no email address for Stripe.')
   const key=connectKey(crypto.randomUUID()),parameters=connectParams(c.shop,{email},key,env.webUrl)
   if(!validConnectCreation(parameters,key))return fail(409,'CONNECT_CLEAR_NOT_ALLOWED','A new setup request could not be built for this shop.')
   const before={status:op.provider_http_status,requestId:op.provider_request_id??null}
   if(!await c.rearm({expectedKey:read.key,newKey:key,platformAccountId:env.stripeTestAccountId,apiVersion:STRIPE_API_VERSION,parameters,sha256:connectHash(parameters),clearedBy:admin.id,reason}))
    return fail(409,'CONNECT_CLEAR_NOT_ALLOWED','The setup changed meanwhile. Refresh and check again.')
   await c.audit('Connect setup cleared for '+shopId+' by '+admin.id+': Stripe had refused it with HTTP '+before.status+(before.requestId?' ('+before.requestId+')':''))
   return {shopId,cleared:true as const}
  })
 }
 return {start,refresh,clear}
}
const connectOnboarding=createConnectOnboarding()
export const startConnectOnboarding=connectOnboarding.start
export const clearConnectSetup=connectOnboarding.clear
export const refreshConnectStatus=connectOnboarding.refresh