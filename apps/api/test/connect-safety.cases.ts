import {test,expect,beforeEach,mock} from 'bun:test'
import {stripeTestCredentialDigest} from '../src/lib/stripe-test-config'
import {connectHash,connectParams,validConnectCreation,validConnectLink,connectAccountStatus,CONNECT_LEASE_MS} from '../src/lib/connect-policy'
import {CONNECT_REPLAY_MS,replayPermitted,dispatchProvenAbsent,connectFailure} from '../src/lib/connect-recovery-policy'
const config:any={stripeSecretKey:'sk_test_connect_fixture',stripeWebhookSecret:'whsec_connect_fixture',stripeTestPublishableKey:'pk_test_connect_fixture',stripeTestAccountId:'acct_platformfixture',paymentSafetyEnabled:true,connectOnboardingSafetyEnabled:true,webUrl:'http://fixture.test'}
config.stripeTestCredentialDigest=stripeTestCredentialDigest(config)
mock.module('../src/lib/env',()=>({env:config}))
mock.module('../src/lib/connect-store',()=>({connectStore:{}}))
mock.module('../src/lib/services',()=>({stripe:()=>{throw Error('NO_TRANSPORT')}}))
const {createConnectOnboarding}=await import('../src/lib/connect-onboarding')
const {clearBlock}=await import('../src/lib/connect-clear-policy')
let audits:string[]=[],clearances:any[]=[],clearSchema=true
let rows:any,accounts:any[],calls:any[],now:number,available:boolean,behavior:string,byKey:Map<string,any>
function reset(){rows={shop:{id:'shop1',owner_id:'seller1',status:'approved',name:'Synthetic',slug:'synthetic'},payout:{stripe_account_id:null},operation:null};accounts=[];calls=[];byKey=new Map();now=Date.now();available=true;behavior='ok';config.connectOnboardingSafetyEnabled=true;config.stripeTestAccountId='acct_platformfixture';config.stripeTestCredentialDigest=stripeTestCredentialDigest(config)}
beforeEach(reset)
beforeEach(()=>{audits=[];clearances=[];clearSchema=true})
let chain=Promise.resolve()
const store:any={ready:async()=>true,clearReady:async()=>clearSchema,transaction:async(_id:string,fn:any)=>{const prior=chain;let release:any;chain=new Promise<void>(r=>release=r);await prior;const copy=structuredClone(rows);let priorDispatch=copy.operation?.dispatch_state;try{const ctx:any={...copy,at:now,insert:async(o:any)=>{ctx.operation=o;priorDispatch=o.dispatch_state},save:async(o:any)=>{if(priorDispatch==='never_dispatched'&&o.dispatch_state==='possible')o.first_dispatch_at=new Date(now).toISOString();ctx.operation=o;priorDispatch=o.dispatch_state},bind:async(id:string)=>ctx.payout.stripe_account_id=id,status:async(s:string)=>ctx.payout.status=s,accountAvailable:async()=>available,audit:async(a:string)=>{audits.push(a)},
  ownerEmail:async()=>'owner@example.test',
  // The database function (migration 0026): same rule under lock, an archive row, then a fresh never-sent request.
  rearm:async(r:any)=>{const o=ctx.operation;if(!o||o.operation_key!==r.expectedKey||r.newKey===r.expectedKey||clearBlock(o,ctx.payout))return false
   clearances.push({old:structuredClone(o),newKey:r.newKey,by:r.clearedBy,reason:r.reason});const at=new Date(now).toISOString()
   ctx.operation={...o,operation_key:r.newKey,platform_account_id:r.platformAccountId,api_version:r.apiVersion,request_parameters:r.parameters,request_sha256:r.sha256,state:'prepared',attempt_count:0,
    first_attempt_at:null,first_dispatch_at:null,dispatch_state:'never_dispatched',lease_expires_at:null,claim_token:null,candidate_account_id:null,last_error_code:null,response_sha256:null,
    last_request_outcome:null,retry_policy:'replay',provider_http_status:null,next_attempt_at:null,provider_error_type:null,provider_error_code:null,provider_error_param:null,provider_error_message:null,
    provider_request_id:null,created_at:at,updated_at:at};priorDispatch='never_dispatched';return true}};const r=await fn(ctx);rows={shop:ctx.shop,payout:ctx.payout,operation:ctx.operation};return r}finally{release()}}}
const ACCOUNTS='/v2/core/accounts',LINKS='/v2/core/account_links',iso=(ms:number)=>new Date(ms).toISOString()
// A v2 account as Stripe returns it. List pages carry no included fields (configuration, identity).
const v2account=(id:string,metadata:any,created=iso(now),transfers='pending',payouts?:string)=>({id,object:'v2.core.account',applied_configurations:['recipient'],dashboard:'express',created,livemode:false,metadata,
 identity:{country:'us'},configuration:{recipient:{applied:true,capabilities:{stripe_balance:{stripe_transfers:{status:transfers,status_details:[]},...(payouts?{payouts:{status:payouts,status_details:[]}}:{})}}}}})
const listed=(a:any)=>{const {configuration,identity,...rest}=a;return rest}
const unrelated=(id:string,created=iso(now),metadata:any={shop_id:'other'})=>({id,object:'v2.core.account',applied_configurations:['recipient'],created,metadata})
const provider:any=async(path:string,p:any,method:string,opt:any={})=>{
 calls.push({path,p:structuredClone(p),method,opt});await new Promise(r=>setTimeout(r,1))
 if(path==='/account'){
  if(['attest_503','attest_401','attest_connection'].includes(behavior))throw Object.assign(Error('synthetic platform pre-send failure'),{httpStatus:behavior==='attest_connection'?undefined:Number(behavior.slice(7)),uncertain:behavior!=='attest_401'})
  return {id:config.stripeTestAccountId,object:'account'}
 }
 if(path===ACCOUNTS&&method==='POST'){
  if(behavior==='local')throw Object.assign(Error('synthetic local refusal'),{stripeRequestOutcome:'not_sent'})
  if(typeof opt.beforeConnectDispatch!=='function')throw Error('MISSING_DURABLE_DISPATCH_CALLBACK')
  await opt.beforeConnectDispatch()
  if(behavior==='crash_after_intent')throw Object.assign(Error('process lost after durable intent before fetch'),{uncertain:true})
  if(behavior==='reject')throw Object.assign(Error('invalid parameter'),{uncertain:false,httpStatus:400,safeCode:'PARAMETER_MISSING'})
  if(behavior==='refused')throw Object.assign(Error('refused'),{uncertain:false,httpStatus:400,safeCode:'PARAMETER_INVALID',
   providerError:{type:'invalid_request_error',code:'parameter_invalid',param:null,message:'Stripe no longer recommends Accounts v1 for new Connect integrations.',requestId:'req_6kaZm6zEJ3w31E'}})
  if(['503','429','401','403','400'].includes(behavior))throw Object.assign(Error('synthetic provider failure'),{uncertain:['503','429'].includes(behavior),httpStatus:Number(behavior),safeCode:behavior==='400'?'PLATFORM_ACCOUNT_REQUIRED':'FIXTURE_ERROR'})
  if(behavior==='connection')throw Object.assign(Error('synthetic connection loss'),{uncertain:true})
  const key=opt.idempotencyKey
  let a=byKey.get(key)
  if(!a){a=v2account('acct_fixture'+(byKey.size+1),p.metadata);accounts.push(a);byKey.set(key,a)}
  if(behavior==='loss')throw Object.assign(Error('lost'),{uncertain:true})
  if(behavior==='invalid')return {...a,metadata:{shop_id:'other'}}
  return a
 }
 if(path===ACCOUNTS&&method==='GET'){
  // Accounts v2 lists have no creation filter; the page token is an offset carried in next_page_url.
  let all=behavior==='empty'?[]:behavior==='duplicate'?[...accounts,...accounts]:accounts
  all=all.slice().sort((a,b)=>Date.parse(b.created)-Date.parse(a.created)||b.id.localeCompare(a.id))
  const size=Number(p.limit),start=Number(p.page||0),data=all.slice(start,start+size).map(listed),more=behavior==='incomplete'||start+data.length<all.length
  return {data,next_page_url:behavior==='foreign_cursor'?'https://evil.test/v2/core/accounts?page=1':more?`${ACCOUNTS}?limit=${size}&page=${start+data.length}`:null,previous_page_url:null}
 }
 if(path.startsWith(ACCOUNTS+'/')&&method==='GET'){const a=accounts.find(a=>a.id===path.slice(ACCOUNTS.length+1));return behavior==='no_include'&&a?listed(a):a}
 if(path===LINKS&&method==='POST')return {object:'v2.core.account_link',account:p.account,created:iso(now),livemode:false,use_case:p.use_case,url:behavior==='badlink'?'https://evil.test':('https://connect.stripe.com/setup/e/'+p.account+'/synthetic'),expires_at:iso(now+300000)}
 throw Error('unmodeled')
}
const actor={id:'seller1',email:'synthetic@example.test'},start=()=>createConnectOnboarding(store,provider).start('shop1',actor)
const posts=()=>calls.filter(c=>c.path===ACCOUNTS&&c.method==='POST'),lists=()=>calls.filter(c=>c.path===ACCOUNTS&&c.method==='GET')
const retryClock=()=>{now=Math.max(now+2001,Date.parse(rows.operation?.next_attempt_at||'')||0)}
const lose=async()=>{behavior='loss';await expect(start()).rejects.toMatchObject({status:409});behavior='ok';retryClock()}
test('frozen Express request and durable identity',async()=>{await start();expect(rows.operation.state).toBe('linked');expect(posts()[0].opt.idempotencyKey).toBe(rows.operation.operation_key);expect(validConnectCreation(posts()[0].p,rows.operation.operation_key)).toBe(true)})
test('accounts are created only with the Accounts v2 recipient request',async()=>{await start();const p=posts()[0].p
 expect(calls.some(c=>c.path==='/accounts'||c.path.startsWith('/accounts/')||c.path==='/account_links')).toBe(false)
 expect(p).toEqual({contact_email:actor.email,display_name:'Synthetic',identity:{country:'US'},dashboard:'express',defaults:{responsibilities:{fees_collector:'application',losses_collector:'application'}},
  configuration:{recipient:{capabilities:{stripe_balance:{stripe_transfers:{requested:true}}}}},include:['configuration.recipient','identity'],metadata:{shop_id:'shop1',connect_operation_key:rows.operation.operation_key}})
 expect(p.type).toBeUndefined();expect(p.capabilities).toBeUndefined()})
test('status read asks for the recipient configuration and the link onboards it',async()=>{await start()
 const read=calls.find(c=>c.path==='/v2/core/accounts/acct_fixture1');expect(read.method).toBe('GET');expect(read.p).toEqual({include:['configuration.recipient','requirements']})
 const link=calls.find(c=>c.path===LINKS);expect(link.p).toEqual({account:'acct_fixture1',use_case:{type:'account_onboarding',account_onboarding:{refresh_url:'http://fixture.test/studio/payouts?refresh=1',return_url:'http://fixture.test/studio/payouts?return=1'}}})
 expect(link.opt.idempotencyKey).toMatch(/^vb-connect-link-/)})
test('a public https site is sent to Stripe as the business URL',()=>{const key='vb-connect-test-'+crypto.randomUUID()+'-account-v1',p=connectParams(rows.shop,actor,key,'https://voxbooths.example')
 expect(p.defaults.profile).toEqual({business_url:'https://voxbooths.example/shop/synthetic'});expect(validConnectCreation(p,key)).toBe(true)
 expect(validConnectCreation({...p,defaults:{...p.defaults,profile:{business_url:'http://voxbooths.example/shop/synthetic'}}},key)).toBe(false)
 expect(connectParams(rows.shop,actor,key,config.webUrl).defaults).not.toHaveProperty('profile')})
test('a v1 journal row from before Accounts v2 is held for review and never resent',async()=>{const key='vb-connect-test-'+crypto.randomUUID()+'-account-v1'
 const v1={type:'express',country:'US',email:actor.email,business_profile:{name:'Synthetic',url:'https://voxbooths.example/shop/synthetic'},capabilities:{transfers:{requested:true}},metadata:{shop_id:'shop1',connect_operation_key:key}}
 expect(validConnectCreation(v1,key)).toBe(false)
 rows.operation={shop_id:'shop1',operation_key:key,platform_account_id:config.stripeTestAccountId,api_version:'2026-10-28.endive',request_parameters:v1,request_sha256:connectHash(v1),state:'needs_reconciliation',attempt_count:1,first_attempt_at:iso(now-60000),
  first_dispatch_at:iso(now-60000),dispatch_state:'possible',lease_expires_at:null,claim_token:null,linked_account_id:null,candidate_account_id:null,last_error_code:'PROVIDER_VALIDATION_REVIEW',response_sha256:null,created_at:iso(now-60000),updated_at:iso(now-60000),
  last_request_outcome:'response',retry_policy:'review',provider_http_status:400,next_attempt_at:null}
 await expect(start()).rejects.toMatchObject({status:409,code:'CONNECT_RECONCILIATION_REQUIRED'});expect(calls).toHaveLength(0)})
test('repeated clicks reuse account but refresh onboarding link',async()=>{await start();await start();expect(posts()).toHaveLength(1);expect(calls.filter(c=>c.path===LINKS)).toHaveLength(2)})
test('16 concurrent clicks create exactly one account',async()=>{const all=await Promise.allSettled(Array.from({length:16},start));expect(posts()).toHaveLength(1);expect(rows.payout.stripe_account_id).toBe('acct_fixture1');expect(all.some(r=>r.status==='fulfilled')).toBe(true);expect(all.filter(r=>r.status==='rejected').every((r:any)=>r.reason.status===409)).toBe(true)})
test('lost response preserves uncertainty',async()=>{await lose();expect(rows.operation.state).toBe('needs_reconciliation');expect(rows.payout.stripe_account_id).toBeNull();expect(rows.operation.last_request_outcome).toBe('unknown')})
test('restart recovery uses GET with original identity',async()=>{await lose();const key=rows.operation.operation_key;await start();expect(posts()).toHaveLength(1);expect(rows.operation.operation_key).toBe(key)})
test('beyond retention a verified account can still be adopted without POST',async()=>{await lose();now+=7*86400000;await start();expect(posts()).toHaveLength(1)})
test('complete empty scan permits only same-key same-parameters replay within window',async()=>{await lose();behavior='empty';await start();expect(posts()).toHaveLength(2);expect(byKey.size).toBe(1);expect(posts()[1].opt.idempotencyKey).toBe(posts()[0].opt.idempotencyKey);expect(posts()[1].p).toEqual(posts()[0].p)})
test.each(['duplicate','incomplete'])('recovery %s scan cannot authorize POST',async(mode)=>{await lose();behavior=mode;await expect(start()).rejects.toMatchObject({status:409});expect(rows.payout.stripe_account_id).toBeNull();expect(posts()).toHaveLength(1)})
test('invalid response evidence hashed privately',async()=>{behavior='invalid';await expect(start()).rejects.toMatchObject({status:409});expect(rows.operation.response_sha256).toHaveLength(64);expect(rows.operation.candidate_account_id).toBe('acct_fixture1');expect(rows.payout.stripe_account_id).toBeNull();expect(rows.operation.retry_policy).toBe('review')})
test('parameter changes require review rather than permanent rejection or new key',async()=>{behavior='reject';await expect(start()).rejects.toMatchObject({status:409});retryClock();behavior='ok';await expect(start()).rejects.toMatchObject({status:409});expect(posts()).toHaveLength(1);expect(rows.operation.state).toBe('needs_reconciliation');expect(rows.operation.retry_policy).toBe('review')})
test('cross-vendor association blocked',async()=>{available=false;await expect(start()).rejects.toMatchObject({status:409});expect(rows.payout.stripe_account_id).toBeNull();expect(rows.operation.last_error_code).toBe('ACCOUNT_ALREADY_ASSOCIATED')})
test('non-owner denied before provider mutation',async()=>{await expect(createConnectOnboarding(store,provider).start('shop1',{...actor,id:'other'})).rejects.toMatchObject({status:403});expect(calls).toHaveLength(0)})
test('suspended shop cannot refresh link',async()=>{await start();rows.shop.status='suspended';const n=calls.length;await expect(start()).rejects.toMatchObject({status:403});expect(calls).toHaveLength(n)})
test('platform configuration drift blocks recovery',async()=>{await lose();const n=calls.length;config.stripeTestAccountId='acct_drift';config.stripeTestCredentialDigest=stripeTestCredentialDigest(config);await expect(start()).rejects.toMatchObject({status:409});expect(calls).toHaveLength(n)})
test('request hash mismatch blocks recovery',async()=>{await lose();rows.operation.request_parameters.contact_email='changed@example.test';const n=calls.length;await expect(start()).rejects.toMatchObject({status:409});expect(calls).toHaveLength(n)})
test('profile changes do not alter frozen request',async()=>{await lose();const h=rows.operation.request_sha256;rows.shop.name='New name';await start();expect(rows.operation.request_sha256).toBe(h);expect(posts()).toHaveLength(1)})
test('active lease cannot resend after restart',async()=>{await lose();rows.operation.state='in_flight';rows.operation.claim_token=crypto.randomUUID();rows.operation.lease_expires_at=new Date(now+CONNECT_LEASE_MS).toISOString();const n=calls.length;await expect(start()).rejects.toMatchObject({status:409,code:'CONNECT_SETUP_IN_PROGRESS'});expect(calls).toHaveLength(n)})
test('expired lease reconciles using GET',async()=>{await lose();rows.operation.state='in_flight';rows.operation.claim_token=crypto.randomUUID();rows.operation.lease_expires_at=new Date(now-1).toISOString();await start();expect(posts()).toHaveLength(1)})
test('disabled gate cannot fall back',async()=>{config.connectOnboardingSafetyEnabled=false;await expect(start()).rejects.toMatchObject({status:503});expect(rows.operation).toBeNull();expect(calls).toHaveLength(0)})
test('missing schema fails before mutation',async()=>{await expect(createConnectOnboarding({...store,ready:async()=>false},provider).start('shop1',actor)).rejects.toMatchObject({status:503});expect(calls).toHaveLength(0)})
test('legacy binding verified without creation',async()=>{rows.payout.stripe_account_id='acct_legacy';accounts.push(v2account('acct_legacy',{shop_id:'shop1'},iso(now),'active','active'));await start();expect(posts()).toHaveLength(0);expect(rows.payout.status).toBe('active')})
test('incomplete capability remains onboarding',async()=>{await start();expect(rows.payout.status).toBe('onboarding')})
test('a status read without the recipient configuration is never taken as a status',async()=>{await start();const n=calls.length;behavior='no_include';await expect(start()).rejects.toMatchObject({status:409});expect(rows.operation.last_error_code).toBe('CURRENT_ACCOUNT_MISMATCH');expect(calls.slice(n).some(c=>c.path===LINKS)).toBe(false)})
test('active needs stripe transfers active and no restricted payouts',()=>{
 expect(connectAccountStatus(v2account('acct_a',{},iso(now),'active'))).toBe('active')
 expect(connectAccountStatus(v2account('acct_a',{},iso(now),'active','active'))).toBe('active')
 for(const [t,p] of [['pending',undefined],['restricted','active'],['active','pending'],['active','restricted'],['rejected',undefined]] as const)expect(connectAccountStatus(v2account('acct_a',{},iso(now),t,p))).toBe('onboarding')
 const off=v2account('acct_a',{},iso(now),'active');off.configuration.recipient.applied=false;expect(connectAccountStatus(off)).toBe('onboarding');expect(connectAccountStatus({})).toBe('onboarding')})
test('invalid link cannot overwrite durable binding',async()=>{behavior='badlink';await expect(start()).rejects.toMatchObject({status:502});expect(rows.operation.state).toBe('linked');expect(rows.operation.last_error_code).toBe('INVALID_ACCOUNT_LINK');behavior='ok';await start();expect(posts()).toHaveLength(1)})
test('link validation rejects wrong account expired and URL credentials',()=>{const link={object:'v2.core.account_link',account:'acct_fixture',url:'https://connect.stripe.com/setup/e/acct_fixture/token',expires_at:iso(now+300000)}
 expect(validConnectLink(link,'acct_fixture',now)).toBe(true);expect(validConnectLink({...link,url:'https://connect.stripe.com/setup/c/acct_other/token'},'acct_fixture',now)).toBe(false);expect(validConnectLink({...link,account:'acct_other'},'acct_fixture',now)).toBe(false)
 expect(validConnectLink({...link,url:'https://x@connect.stripe.com/setup'},'acct_fixture',now)).toBe(false);expect(validConnectLink({...link,expires_at:iso(now-1)},'acct_fixture',now)).toBe(false);expect(validConnectLink({...link,expires_at:Math.floor(now/1000)+300},'acct_fixture',now)).toBe(false)
 expect(validConnectLink({...link,object:'account_link'},'acct_fixture',now)).toBe(false)})
test('unexpected creation parameters rejected',()=>{const key='vb-connect-test-'+crypto.randomUUID()+'-account-v1',p=connectParams(rows.shop,actor,key,config.webUrl);expect(validConnectCreation(p,key)).toBe(true)
 for(const bad of [{...p,controller:{}},{...p,type:'express'},{...p,dashboard:'full'},{...p,identity:{country:'CA'}},{...p,include:['identity']},{...p,defaults:{responsibilities:{fees_collector:'stripe',losses_collector:'stripe'}}},
  {...p,configuration:{merchant:{capabilities:{card_payments:{requested:true}}}}},{...p,display_name:' '},{...p,metadata:{...p.metadata,extra:'x'}}])expect(validConnectCreation(bad,key)).toBe(false)
 expect(validConnectCreation(p,key.replace('-account-v1','-account-v2'))).toBe(false);expect(connectHash(undefined)).toHaveLength(64)})
test.each(['503','429','connection','400','401','403'])('recover %s before creation using GET first then same key',async(mode)=>{behavior=mode;await expect(start()).rejects.toMatchObject({status:409});const op=structuredClone(rows.operation);expect(accounts).toHaveLength(0);expect(op.state).not.toBe('rejected');retryClock();behavior='ok';const before=calls.length;await start();expect(accounts).toHaveLength(1);expect(posts()).toHaveLength(2);expect(posts()[0].opt.idempotencyKey).toBe(posts()[1].opt.idempotencyKey);expect(posts()[0].p).toEqual(posts()[1].p);expect(calls.slice(before).findIndex(c=>c.path===ACCOUNTS&&c.method==='GET')).toBeLessThan(calls.slice(before).findIndex(c=>c.path===ACCOUNTS&&c.method==='POST'));expect(rows.operation.first_attempt_at).toBe(op.first_attempt_at)})
test('configuration corrected by credential rotation is attested to same platform',async()=>{behavior='401';await expect(start()).rejects.toMatchObject({status:409});const key=rows.operation.operation_key;config.stripeSecretKey='sk_test_rotated_fixture';config.stripeTestCredentialDigest=stripeTestCredentialDigest(config);retryClock();behavior='ok';await start();expect(rows.operation.operation_key).toBe(key);expect(accounts).toHaveLength(1)})
test('local refusal after claim records not_sent and can recover',async()=>{behavior='local';await expect(start()).rejects.toMatchObject({status:409});expect(rows.operation.state).toBe('not_sent');expect(rows.operation.last_request_outcome).toBe('not_sent');expect(accounts).toHaveLength(0);retryClock();behavior='ok';await start();expect(accounts).toHaveLength(1)})
test('expired retention with no match never replays',async()=>{behavior='connection';await expect(start()).rejects.toMatchObject({status:409});now+=CONNECT_REPLAY_MS+1;behavior='ok';await expect(start()).rejects.toMatchObject({status:409});expect(posts()).toHaveLength(1);expect(rows.operation.last_error_code).toBe('REPLAY_WINDOW_OR_POLICY_REVIEW')})
test('missing or future first-dispatch evidence never permits replay',()=>{expect(replayPermitted({...rows.operation,dispatch_state:'possible',first_dispatch_at:null} as any,now)).toBe(false);expect(replayPermitted({dispatch_state:'possible',first_dispatch_at:new Date(now+120000).toISOString()} as any,now)).toBe(false)})
test('accounts beyond one page are completely paginated',async()=>{await lose();const target=accounts[0];target.created=iso(now-1000);for(let i=0;i<150;i++)accounts.push(unrelated('acct_unrelated'+i));const before=lists().length;await start()
 const pages=lists().slice(before);expect(pages).toHaveLength(8);expect(pages[0].p).toEqual({limit:20,applied_configurations:['recipient']});expect(pages[1].p).toEqual({limit:'20',page:'20'});expect(posts()).toHaveLength(1);expect(rows.payout.stripe_account_id).toBe(target.id)})
test('older unrelated accounts are read and ignored',async()=>{await lose();for(let i=0;i<60;i++)accounts.push(unrelated('acct_historical'+i,iso(86400000+i),{}));await start();expect(posts()).toHaveLength(1);expect(rows.payout.stripe_account_id).toBe('acct_fixture1')})
test('a next page outside the account list is never followed',async()=>{await lose();behavior='foreign_cursor';const n=lists().length;await expect(start()).rejects.toMatchObject({status:409});expect(lists()).toHaveLength(n+1);expect(rows.operation.last_error_code).toBe('INVALID_ACCOUNT_CURSOR');expect(posts()).toHaveLength(1)})
test('exhausted pagination cannot replay even with zero matching accounts',async()=>{behavior='connection';await expect(start()).rejects.toMatchObject({status:409});retryClock();behavior='ok';for(let i=0;i<300;i++)accounts.push(unrelated('acct_dense'+i,iso(now),{}));await expect(start()).rejects.toMatchObject({status:409});expect(posts()).toHaveLength(1);expect(rows.operation.last_error_code).toBe('ACCOUNT_SEARCH_INCOMPLETE')})
test('malicious matching key with wrong shop is never adopted or replayed',async()=>{await lose();accounts[0].metadata.shop_id='victim';await expect(start()).rejects.toMatchObject({status:409});expect(posts()).toHaveLength(1);expect(rows.payout.stripe_account_id).toBeNull()})
test('actual platform mismatch blocks every account POST',async()=>{const bad:any=async(path:string,...rest:any[])=>path==='/account'?{id:'acct_otherplatform',object:'account'}:provider(path,...rest);await expect(createConnectOnboarding(store,bad).start('shop1',actor)).rejects.toMatchObject({status:409});expect(posts()).toHaveLength(0);expect(rows.operation.last_error_code).toBe('PLATFORM_IDENTITY_MISMATCH')})
test('durable retry backoff suppresses request storms',async()=>{behavior='503';await expect(start()).rejects.toMatchObject({status:409});const n=calls.length;behavior='ok';await expect(start()).rejects.toMatchObject({status:409,code:'CONNECT_RETRY_LATER'});expect(calls).toHaveLength(n)})
test('provider Retry-After and Should-Retry false are respected',()=>{const f=connectFailure({httpStatus:429,uncertain:true,retryAfterMs:120000},1);expect(f.delayMs).toBe(120000);expect(f.policy).toBe('replay');expect(connectFailure({httpStatus:503,uncertain:true,shouldRetry:false},1).policy).toBe('review')})
test('stale response cannot overwrite account bound by a newer claim',async()=>{let release!:()=>void,reached!:()=>void;const gate=new Promise<void>(r=>release=r),ready=new Promise<void>(r=>reached=r);let once=true;const paused:any=async(...a:any[])=>{const result=await provider(...a);if(a[0]===ACCOUNTS&&a[2]==='POST'&&once){once=false;reached();await gate}return result};const service=createConnectOnboarding(store,paused),old=service.start('shop1',actor);await ready;now+=CONNECT_LEASE_MS+1;await start();const bound=rows.payout.stripe_account_id;release();await expect(old).rejects.toMatchObject({status:409});expect(rows.payout.stripe_account_id).toBe(bound);expect(rows.operation.state).toBe('linked');expect(posts()).toHaveLength(1)})
test('process paused before dispatch cannot send after its claim was replaced',async()=>{let release!:()=>void,reached!:()=>void;const gate=new Promise<void>(r=>release=r),ready=new Promise<void>(r=>reached=r);let once=true;const paused:any=async(...a:any[])=>{const result=await provider(...a);if(a[0]==='/account'&&once){once=false;reached();await gate}return result};const old=createConnectOnboarding(store,paused).start('shop1',actor);await ready;now+=CONNECT_LEASE_MS+1;await start();release();await expect(old).rejects.toMatchObject({status:409});expect(posts()).toHaveLength(1);expect(rows.operation.state).toBe('linked')})
test('rate limit rejects excessive linked-account setup requests',async()=>{const service=createConnectOnboarding(store,provider);await service.start('shop1',actor);for(let i=0;i<29;i++)await service.start('shop1',actor);const n=calls.length;await expect(service.start('shop1',actor)).rejects.toMatchObject({status:429,code:'CONNECT_RATE_LIMITED'});expect(calls).toHaveLength(n)})
test('legacy rejected rows remain owner-controlled without automatic reset',async()=>{behavior='connection';await expect(start()).rejects.toMatchObject({status:409});rows.operation.state='rejected';retryClock();const n=calls.length;await expect(start()).rejects.toMatchObject({status:409});expect(calls).toHaveLength(n)})
test.each(['attest_503','attest_401','attest_connection','local'])('never dispatched %s permits first original request after 23 hours',async mode=>{
 behavior=mode;await expect(start()).rejects.toMatchObject({status:409})
 const first=structuredClone(rows.operation),priorActual=accounts.length
 expect(dispatchProvenAbsent(first)).toBe(true);expect(first.first_dispatch_at).toBeNull();expect(priorActual).toBe(0)
 now+=23*3600000+60000;behavior='ok';await start()
 expect(accounts).toHaveLength(1);expect(rows.operation.operation_key).toBe(first.operation_key);expect(rows.operation.request_sha256).toBe(first.request_sha256)
 expect(rows.operation.first_attempt_at).toBe(first.first_attempt_at);expect(Date.parse(rows.operation.first_dispatch_at)).toBe(now)
})
test.each(['attest_503','attest_401','attest_connection','local'])('never dispatched %s permits first original request after 8 days',async mode=>{
 behavior=mode;await expect(start()).rejects.toMatchObject({status:409});const first=structuredClone(rows.operation)
 expect(dispatchProvenAbsent(first)).toBe(true);now+=8*86400000;behavior='ok';await start()
 expect(accounts).toHaveLength(1);expect(rows.operation.operation_key).toBe(first.operation_key);expect(rows.operation.request_parameters).toEqual(first.request_parameters)
 expect(rows.operation.first_attempt_at).toBe(first.first_attempt_at);expect(Date.parse(rows.operation.first_dispatch_at)).toBe(now)
})
test('crash after intent preserves uncertainty and original dispatch deadline',async()=>{
 behavior='crash_after_intent';await expect(start()).rejects.toMatchObject({status:409})
 const first=rows.operation.first_dispatch_at
 expect(rows.operation.dispatch_state).toBe('possible');expect(first).not.toBeNull();expect(accounts).toHaveLength(0)
 now+=8*86400000;behavior='ok';const n=posts().length;await expect(start()).rejects.toMatchObject({status:409})
 expect(posts()).toHaveLength(n);expect(rows.operation.first_dispatch_at).toBe(first);expect(rows.operation.retry_policy).toBe('review')
})
test.each([undefined,null,'legacy_unknown'])('null timestamp with %s dispatch telemetry is not absence proof',async state=>{
 behavior='attest_503';await expect(start()).rejects.toMatchObject({status:409});rows.operation.dispatch_state=state;rows.operation.first_dispatch_at=null;retryClock();behavior='ok'
 const n=posts().length;await expect(start()).rejects.toMatchObject({status:409});expect(posts()).toHaveLength(n);expect(accounts).toHaveLength(0)
})
test.each([-1,0,1])('dispatch replay boundary delta %d milliseconds',delta=>{
 const first=now-CONNECT_REPLAY_MS-delta
 expect(replayPermitted({dispatch_state:'possible',first_dispatch_at:new Date(first).toISOString()} as any,now)).toBe(delta<0)
})
test('400 review cannot be laundered by a later platform 503 and retry',async()=>{
 behavior='reject';await expect(start()).rejects.toMatchObject({status:409});expect(rows.operation.retry_policy).toBe('review')
 const n=calls.length;retryClock();behavior='attest_503';await expect(start()).rejects.toMatchObject({status:409})
 expect(rows.operation.retry_policy).toBe('review');expect(calls).toHaveLength(n)
 retryClock();behavior='ok';await expect(start()).rejects.toMatchObject({status:409});expect(calls).toHaveLength(n);expect(accounts).toHaveLength(0)
})
test('hold joins latest stored review policy after an in-flight platform failure',async()=>{
 let release!:()=>void,reached!:()=>void
 const gate=new Promise<void>(r=>release=r),ready=new Promise<void>(r=>reached=r)
 const paused:any=async(...a:any[])=>{if(a[0]==='/account'){reached();await gate;throw Object.assign(Error('platform 503'),{httpStatus:503,uncertain:true})}return provider(...a)}
 const pending=createConnectOnboarding(store,paused).start('shop1',actor);await ready;rows.operation.retry_policy='review';release()
 await expect(pending).rejects.toMatchObject({status:409});expect(rows.operation.retry_policy).toBe('review')
 retryClock();behavior='ok';await expect(start()).rejects.toMatchObject({status:409});expect(posts()).toHaveLength(0)
})
test('later not_sent telemetry never erases an earlier possible dispatch',async()=>{
 behavior='connection';await expect(start()).rejects.toMatchObject({status:409});const first=rows.operation.first_dispatch_at
 retryClock();behavior='local';await expect(start()).rejects.toMatchObject({status:409});expect(rows.operation.first_dispatch_at).toBe(first);expect(rows.operation.dispatch_state).toBe('possible')
 now+=8*86400000;behavior='ok';const n=posts().length;await expect(start()).rejects.toMatchObject({status:409});expect(posts()).toHaveLength(n)
})
test('first claim age does not consume the later dispatch replay window',async()=>{
 behavior='attest_503';await expect(start()).rejects.toMatchObject({status:409});const key=rows.operation.operation_key,claim=rows.operation.first_attempt_at
 now+=8*86400000;behavior='loss';await expect(start()).rejects.toMatchObject({status:409});const dispatch=rows.operation.first_dispatch_at
 expect(dispatch).not.toBe(claim);expect(rows.operation.first_attempt_at).toBe(claim)
 now+=2*3600000;behavior='empty';await start()
 expect(accounts).toHaveLength(1);expect(posts()).toHaveLength(2);expect(posts().every(p=>p.opt.idempotencyKey===key)).toBe(true);expect(rows.operation.first_dispatch_at).toBe(dispatch)
})
const onboarding=()=>createConnectOnboarding(store,provider)
const activate=(a:any)=>{a.configuration.recipient.capabilities.stripe_balance.stripe_transfers.status='active'}
test('refresh shows a seller back from Stripe the current status',async()=>{await start();expect(rows.payout.status).toBe('onboarding');activate(accounts[0]);const n=calls.length
 expect(await onboarding().refresh('shop1',actor)).toBe('active');expect(rows.payout.status).toBe('active')
 expect(calls.slice(n).map(c=>c.method+' '+c.path)).toEqual(['GET /v2/core/accounts/acct_fixture1']);expect(calls.at(-1).p).toEqual({include:['configuration.recipient','requirements']})})
test('refresh keeps onboarding while Stripe still needs details',async()=>{await start();expect(await onboarding().refresh('shop1',actor)).toBe('onboarding');expect(rows.payout.status).toBe('onboarding')})
test('refresh never throws and never reads another seller account',async()=>{await start();const n=calls.length
 expect(await onboarding().refresh('shop1',{...actor,id:'other'})).toBeNull();expect(calls).toHaveLength(n)
 const down:any=async()=>{throw Object.assign(Error('synthetic outage'),{httpStatus:503})}
 expect(await createConnectOnboarding(store,down).refresh('shop1',actor)).toBeNull();expect(rows.payout.status).toBe('onboarding')
 config.connectOnboardingSafetyEnabled=false;expect(await onboarding().refresh('shop1',actor)).toBeNull();expect(calls).toHaveLength(n)})
test('refresh reads only a linked account that is still onboarding',async()=>{expect(await onboarding().refresh('shop1',actor)).toBeNull();expect(calls).toHaveLength(0)
 await start();rows.payout.status='active';const n=calls.length;expect(await onboarding().refresh('shop1',actor)).toBeNull();expect(calls).toHaveLength(n)})
test('refresh ignores an account whose metadata names another shop',async()=>{await start();accounts[0].metadata.shop_id='victim';activate(accounts[0])
 expect(await onboarding().refresh('shop1',actor)).toBeNull();expect(rows.payout.status).toBe('onboarding')})
test('refresh is rate limited per seller and shop',async()=>{await start();const s=onboarding();for(let i=0;i<12;i++)await s.refresh('shop1',actor);const n=calls.length
 expect(await s.refresh('shop1',actor)).toBeNull();expect(calls).toHaveLength(n)})
test('a refused setup keeps what Stripe said and its request id for Marketplace Admin',async()=>{behavior='refused';await expect(start()).rejects.toMatchObject({status:409})
 expect(rows.operation).toMatchObject({state:'needs_reconciliation',retry_policy:'review',provider_http_status:400,last_error_code:'PROVIDER_VALIDATION_REVIEW',
  provider_error_type:'invalid_request_error',provider_error_code:'parameter_invalid',provider_error_param:null,provider_request_id:'req_6kaZm6zEJ3w31E',
  provider_error_message:'Stripe no longer recommends Accounts v1 for new Connect integrations.'})})
test('a refusal that carries no Stripe details stores none',async()=>{behavior='reject';await expect(start()).rejects.toMatchObject({status:409})
 expect(rows.operation.provider_request_id).toBeNull();expect(rows.operation.provider_error_message).toBeNull()})
const admin={id:'admin1'},clear=(reason:string|null='Stripe refused the request')=>createConnectOnboarding(store,provider).clear('shop1',admin,reason)
test('Marketplace Admin clears a setup Stripe refused, and the seller starts again with a new key',async()=>{behavior='refused';await expect(start()).rejects.toMatchObject({status:409})
 const old=rows.operation.operation_key;calls=[]
 await expect(clear()).resolves.toEqual({shopId:'shop1',cleared:true})
 expect(lists()).toHaveLength(1);expect(lists()[0].p).toEqual({limit:20,applied_configurations:['recipient']});expect(posts()).toHaveLength(0)
 expect(rows.operation).toMatchObject({state:'prepared',attempt_count:0,retry_policy:'replay',dispatch_state:'never_dispatched',provider_http_status:null,provider_request_id:null,last_error_code:null})
 expect(rows.operation.operation_key).not.toBe(old);expect(validConnectCreation(rows.operation.request_parameters,rows.operation.operation_key)).toBe(true)
 expect(rows.operation.request_parameters.contact_email).toBe('owner@example.test');expect(rows.operation.request_sha256).toBe(connectHash(rows.operation.request_parameters))
 expect(clearances).toHaveLength(1);expect(clearances[0]).toMatchObject({newKey:rows.operation.operation_key,by:'admin1',reason:'Stripe refused the request'});expect(clearances[0].old.operation_key).toBe(old)
 expect(audits.at(-1)).toBe('Connect setup cleared for shop1 by admin1: Stripe had refused it with HTTP 400 (req_6kaZm6zEJ3w31E)')
 behavior='ok';await start();expect(rows.operation.state).toBe('linked');expect(posts().at(-1).opt.idempotencyKey).toBe(rows.operation.operation_key)})
test('an account at Stripe carrying this shop stops the clear',async()=>{behavior='refused';await expect(start()).rejects.toMatchObject({status:409});const before=structuredClone(rows.operation)
 accounts.push(v2account('acct_found1',{shop_id:'shop1',connect_operation_key:'vb-connect-test-'+crypto.randomUUID()+'-account-v1'}));behavior='ok'
 await expect(clear()).rejects.toMatchObject({status:409,code:'CONNECT_CLEAR_ACCOUNT_FOUND'});expect(rows.operation).toEqual(before);expect(clearances).toHaveLength(0)})
test('an incomplete Stripe check clears nothing',async()=>{behavior='refused';await expect(start()).rejects.toMatchObject({status:409});const before=structuredClone(rows.operation)
 behavior='incomplete';await expect(clear()).rejects.toMatchObject({status:502,code:'CONNECT_CLEAR_CHECK_FAILED'});expect(rows.operation).toEqual(before)})
test('a setup without a refusal from Stripe is never cleared',async()=>{behavior='503';await expect(start()).rejects.toMatchObject({status:409});calls=[]
 await expect(clear()).rejects.toMatchObject({status:409,code:'CONNECT_CLEAR_NOT_ALLOWED'});expect(calls).toHaveLength(0)
 reset();await start();await expect(clear()).rejects.toMatchObject({status:409,code:'CONNECT_CLEAR_NOT_ALLOWED'})})
test('without database update 0026 the clear is unavailable',async()=>{behavior='refused';await expect(start()).rejects.toMatchObject({status:409});clearSchema=false;calls=[]
 await expect(clear()).rejects.toMatchObject({status:503,code:'CONNECT_CLEAR_SCHEMA_REQUIRED'});expect(calls).toHaveLength(0)})
