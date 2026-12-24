// Synthetic Stripe Accounts v2 objects for the Connect harnesses (connect-safety-postgres.ts, connect-restart-probe.ts).
export const ACCOUNTS='/v2/core/accounts',LINKS='/v2/core/account_links'
export const v2account=(id:string,metadata:any,transfersStatus='pending')=>({id,object:'v2.core.account',applied_configurations:['recipient'],dashboard:'express',created:new Date().toISOString(),livemode:false,metadata,
 identity:{country:'us'},configuration:{recipient:{applied:true,capabilities:{stripe_balance:{stripe_transfers:{status:transfersStatus,status_details:[]}}}}}})
export const unrelated=(id:string)=>({id,object:'v2.core.account',applied_configurations:['recipient'],created:new Date().toISOString(),metadata:{shop_id:'unrelated'}})
export const transfers=(a:any,status:string)=>{a.configuration.recipient.capabilities.stripe_balance.stripe_transfers.status=status}
/** One page of GET /v2/core/accounts: list items carry no included fields; the page token is an offset in next_page_url. */
export function accountPage(all:any[],url:URL){
 const size=Number(url.searchParams.get('limit')||20),start=Number(url.searchParams.get('page')||0)
 const sorted=all.slice().sort((a,b)=>Date.parse(b.created)-Date.parse(a.created)||b.id.localeCompare(a.id))
 const data=sorted.slice(start,start+size).map(({configuration,identity,...rest}:any)=>rest)
 return {data,next_page_url:start+data.length<sorted.length?`${ACCOUNTS}?limit=${size}&page=${start+data.length}`:null,previous_page_url:null}
}
