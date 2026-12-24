import {createHash} from 'node:crypto'
import type {ProviderError} from './stripe-provider-error'
export const CONNECT_LEASE_MS=120000
/** Stripe Accounts v2: a US recipient (separate charges and transfers) that uses the Express Dashboard. Stripe refuses
 *  POST /v1/accounts for new Connect platforms, so accounts are created, read and onboarded only through /v2/core. */
export const CONNECT_PROFILE='express-us-recipient-v2'
export const CONNECT_ACCOUNTS_PATH='/v2/core/accounts'
export const CONNECT_ACCOUNT_LINKS_PATH='/v2/core/account_links'
/** Fields Stripe returns only when asked. A status read needs the recipient configuration. */
export const CONNECT_CREATE_INCLUDE=['configuration.recipient','identity'] as const
export const CONNECT_STATUS_INCLUDE=['configuration.recipient','requirements'] as const
export const CONNECT_STATES=['prepared','not_sent','in_flight','needs_reconciliation','linked','rejected'] as const
export type ConnectState=typeof CONNECT_STATES[number]
export interface ConnectOperation {shop_id:string;operation_key:string;platform_account_id:string;api_version:string;request_parameters:any;request_sha256:string;last_request_outcome?:'not_sent'|'unknown'|'response'|null;retry_policy?:'replay'|'review';provider_http_status?:number|null;next_attempt_at?:string|null;first_dispatch_at?:string|null;dispatch_state?:'never_dispatched'|'possible'|'legacy_unknown';state:ConnectState;attempt_count:number;first_attempt_at:string|null;lease_expires_at:string|null;claim_token:string|null;linked_account_id:string|null;candidate_account_id:string|null;last_error_code:string|null;response_sha256:string|null;created_at:string;updated_at:string
 /** Stripe's own error details for the latest refused request (migration 0025); evidence for Marketplace Admin only. */
 provider_error_type?:string|null;provider_error_code?:string|null;provider_error_param?:string|null;provider_error_message?:string|null;provider_request_id?:string|null}
/** Sets (or, with null, clears) the Stripe error details kept on a journal row. */
export function setProviderError(op:ConnectOperation,e:ProviderError|null|undefined){
 op.provider_error_type=e?.type??null;op.provider_error_code=e?.code??null;op.provider_error_param=e?.param??null
 op.provider_error_message=e?.message??null;op.provider_request_id=e?.requestId??null
}
export const canonical=(v:any):any=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v
export const connectHash=(v:any)=>createHash('sha256').update(JSON.stringify(canonical(v??null))).digest('hex')
export const connectAccountId=(v:any):v is string=>typeof v==='string'&&/^acct_[A-Za-z0-9]+$/.test(v)
/** "account-v1" is the journal's key format (a CHECK in migration 0012), not the Stripe API version. */
const CONNECT_KEY=/^vb-connect-test-[a-f0-9-]{36}-account-v1$/
export const connectKey=(id:string)=>'vb-connect-test-'+id+'-account-v1'
// The one request shape this code sends. Every field is fixed except the seller's contact email, the shop's name, the
// optional public shop URL (sent only for an https site: Stripe expects a public website) and the shop and key metadata.
function connectRequest(email:string,name:string,url:string|undefined,shopId:string,key:string){
 return {contact_email:email,display_name:name,identity:{country:'US'},dashboard:'express',
  defaults:{responsibilities:{fees_collector:'application',losses_collector:'application'},...(url?{profile:{business_url:url}}:{})},
  configuration:{recipient:{capabilities:{stripe_balance:{stripe_transfers:{requested:true}}}}},
  include:[...CONNECT_CREATE_INCLUDE],metadata:{shop_id:shopId,connect_operation_key:key}}
}
export function connectParams(shop:any,actor:any,key:string,webUrl:string){
 const url=webUrl+'/shop/'+shop.slug
 return connectRequest(actor.email,shop.name,/^https:\/\//.test(url)?url:undefined,shop.id,key)
}
export function validConnectCreation(p:any,key?:string){
 if(typeof key!=='string'||!CONNECT_KEY.test(key)||!p||typeof p!=='object'||Array.isArray(p))return false
 const url=p.defaults?.profile?.business_url
 if(typeof p.contact_email!=='string'||!p.contact_email||typeof p.display_name!=='string'||!p.display_name.trim())return false
 if(typeof p.metadata?.shop_id!=='string'||!p.metadata.shop_id||p.metadata.connect_operation_key!==key)return false
 if(url!==undefined&&(typeof url!=='string'||!/^https:\/\/[^\s]+$/.test(url)||url.length>2048))return false
 return connectHash(p)===connectHash(connectRequest(p.contact_email,p.display_name,url,p.metadata.shop_id,key))
}
/** A v2 account that this platform created for this shop. Fields that Stripe returns only with `include` are checked
 *  when present, so list pages (which carry no included fields) can still be matched by their metadata. */
export function connectAccountMatches(a:any,shopId:string,key?:string){
 return connectAccountId(a?.id)&&a.object==='v2.core.account'&&a.closed!==true&&
  Array.isArray(a.applied_configurations)&&a.applied_configurations.includes('recipient')&&
  (a.dashboard===undefined||a.dashboard==='express')&&(a.identity?.country==null||String(a.identity.country).toUpperCase()==='US')&&
  a.metadata?.shop_id===shopId&&(!key||a.metadata?.connect_operation_key===key)
}
/** Active only when Stripe can transfer into the seller's balance and nothing restricts its payouts. */
export function connectAccountStatus(a:any){
 const recipient=a?.configuration?.recipient,balance=recipient?.capabilities?.stripe_balance
 const payouts=balance?.payouts?.status
 return recipient?.applied===true&&balance?.stripe_transfers?.status==='active'&&(payouts===undefined||payouts==='active')?'active':'onboarding'
}
/** A status read must carry the recipient configuration; without it the status is unknown, not "onboarding". */
export const connectStatusReadable=(a:any)=>typeof a?.configuration?.recipient?.applied==='boolean'
export function validConnectLink(link:any,account:string,at:number){
 if(link?.object!=='v2.core.account_link'||link.account!==account||typeof link.url!=='string'||link.url.length>2048||typeof link.expires_at!=='string')return false
 const expires=Date.parse(link.expires_at)
 if(!Number.isFinite(expires)||expires<=at)return false
 try{const u=new URL(link.url);const embedded=u.pathname.match(/(?:^|\/)(acct_[A-Za-z0-9]+)(?:\/|$)/)?.[1];return u.origin==='https://connect.stripe.com'&&!u.username&&!u.password&&!u.hash&&(!embedded||embedded===account)}catch{return false}
}
