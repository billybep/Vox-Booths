import type {ConnectOperation} from './connect-policy'
import type {ProviderError} from './stripe-provider-error'
export const CONNECT_REPLAY_MS=23*60*60*1000
export const CONNECT_CLOCK_SKEW_MS=60_000
export const CONNECT_SEARCH_PAGES=12
/** Accounts v2 list page size. 12 pages of 20 cover 240 recipient accounts; a larger set ends in review, never in POST. */
export const CONNECT_SEARCH_PAGE_SIZE=20
export const CONNECT_SEARCH_TIMEOUT_MS=5000
export type ConnectRequestOutcome='not_sent'|'unknown'|'response'
export type ConnectRetryPolicy='replay'|'review'
export interface ConnectFailure {outcome:ConnectRequestOutcome;policy:ConnectRetryPolicy;code:string;delayMs:number;httpStatus:number|null;providerError?:ProviderError|null}
/** Only explicit protocol state proves absence. Null/missing timestamps alone never do. */
export const dispatchProvenAbsent=(op:ConnectOperation)=>op.dispatch_state==='never_dispatched'&&op.first_dispatch_at===null
export function replayPermitted(op:ConnectOperation,at:number){
 const first=Date.parse(op.first_dispatch_at||'')
 return op.dispatch_state==='possible'&&Number.isFinite(first)&&first<=at+CONNECT_CLOCK_SKEW_MS&&at-first<CONNECT_REPLAY_MS
}
export const creationPermitted=(op:ConnectOperation,at:number)=>dispatchProvenAbsent(op)||replayPermitted(op,at)
export function connectFailure(e:any,attempt:number):ConnectFailure {
 const status=Number.isInteger(e?.httpStatus)?e.httpStatus:null
 const local=e?.stripeRequestOutcome==='not_sent'
 const configuration=local||status===401||status===403||(status===400&&['PLATFORM_ACCOUNT_REQUIRED','PLATFORM_ACCOUNT_NOT_ENABLED','CONNECT_NOT_ENABLED'].includes(e?.safeCode))
 const validation=status===400&&!configuration
 const blocked=e?.shouldRetry===false||e?.safeCode==='IDEMPOTENCY_KEY_MISMATCH'||e?.safeCode==='IDEMPOTENCY_ERROR'
 const retryable=local||configuration||status===429||status===408||status===409||(status!=null&&status>=500)||e?.uncertain===true||(!status&&e?.uncertain!==false)
 return {outcome:local?'not_sent':status?'response':'unknown',policy:blocked||validation&&e?.shouldRetry!==true||!retryable?'review':'replay',
  code:local?'LOCAL_REQUEST_NOT_SENT':configuration?'PROVIDER_CONFIGURATION_REQUIRED':validation?'PROVIDER_VALIDATION_REVIEW':blocked?'PROVIDER_REQUEST_REVIEW':'ACCOUNT_OUTCOME_UNCERTAIN',
  delayMs:Math.max(Math.min(60_000,2000*2**Math.min(5,Math.max(0,attempt-1))),Number.isFinite(e?.retryAfterMs)?Math.max(0,Math.min(86400000,e.retryAfterMs)):0),
  httpStatus:status,providerError:status&&e?.providerError?e.providerError:null}
}
export interface ConnectDispatchWindow {databaseAt:number;monotonicAt:number;leaseExpiresAt:number;replayExpiresAt:number}
export function connectDispatchPermitted(window:ConnectDispatchWindow|undefined,monotonicAt=performance.now()){
 if(!window||![window.databaseAt,window.monotonicAt,window.leaseExpiresAt,window.replayExpiresAt,monotonicAt].every(Number.isFinite))return false
 const elapsed=monotonicAt-window.monotonicAt
 // The anchor is captured before acquiring the DB fence; overestimating elapsed time fails safely.
 return elapsed>=0&&window.databaseAt+elapsed<Math.min(window.leaseExpiresAt,window.replayExpiresAt)
}