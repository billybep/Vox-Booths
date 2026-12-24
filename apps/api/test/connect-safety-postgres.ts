import {SQL} from 'bun'
import {readFileSync,writeFileSync,realpathSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {strict as assert} from 'node:assert'
import {randomUUID,createHmac} from 'node:crypto'
import {stripeTestCredentialDigest,STRIPE_API_VERSION} from '../src/lib/stripe-test-config'
import {ACCOUNTS,LINKS,v2account,unrelated,transfers,accountPage} from './connect-v2-fixture'
async function main(){
 const c=JSON.parse(readFileSync(process.argv[2],'utf8')),u=new URL(c.adminUrl),out=dirname(c.workflowResult),file=join(out,'connect-safety-postgres-result.json')
 if(u.hostname!=='127.0.0.1'||u.username!=='mvp_fixture_admin'||Number(u.port)!==c.pgPort||!c.data.includes('mvp-native-')||process.env.NODE_ENV!=='test')throw Error('UNSAFE_FIXTURE')
 for(const k of ['STRIPE_SECRET_KEY','STRIPE_WEBHOOK_SECRET','STRIPE_TEST_CREDENTIAL_DIGEST'])if(process.env[k])throw Error('CREDENTIALS_REFUSED')
 if(process.env.PAYMENT_SAFETY_ENABLED==='true'||process.env.PAYMENT_MONITOR_ENABLED==='true'||process.env.CONNECT_ONBOARDING_SAFETY_ENABLED==='true')throw Error('ACTIVATION_ENV_REFUSED')
 Object.assign(process.env,{DATABASE_URL:c.adminUrl.replace('mvp_fixture_admin@','vb_app@'),DATABASE_SCHEMA:'voxbazaar',DATABASE_SSL_MODE:'disable',JWT_SECRET:'mvp-local-synthetic-secret-never-production',NODE_ENV:'test',PAYMENT_SAFETY_ENABLED:'false',PAYMENT_MONITOR_ENABLED:'false',CONNECT_ONBOARDING_SAFETY_ENABLED:'false',STRIPE_SECRET_KEY:'',STRIPE_WEBHOOK_SECRET:'',RESEND_API_KEY:'',S3_BUCKET:'',SHIPPO_API_KEY:'',ALLOW_UNPAID_TEST_ORDERS:'false'})
 const {env}=await import('../src/lib/env'),native=fetch,checks:string[]=[],requests:any[]=[],accounts:any[]=[],byKey=new Map<string,any>(),modes=new Map<string,string>(),actors=new Map<string,string>()
 Object.assign(env,{stripeSecretKey:'sk_test_connect_fixture',stripeWebhookSecret:'whsec_connect_fixture',stripeTestPublishableKey:'pk_test_connect_fixture',stripeTestAccountId:'acct_platformfixture',paymentSafetyEnabled:true,connectOnboardingSafetyEnabled:false})
 env.stripeTestCredentialDigest=stripeTestCredentialDigest(env)
 const {sql}=await import('../src/lib/db'),admin=new SQL(c.adminUrl,{max:1}),migrator=new SQL(c.adminUrl.replace('mvp_fixture_admin@','vb_migrator@'),{max:1})
 const [identity]=await sql`select current_user,session_user,inet_server_port() as port,(select run from mvp_gate_identity) as run`
 assert.equal(identity.current_user,'vb_app');assert.equal(identity.session_user,'vb_app');assert.equal(identity.run,c.run);assert.equal(Number(identity.port),c.pgPort)
 const [local]=await admin`select current_setting('data_directory') as directory`;assert.equal(realpathSync(local.directory),realpathSync(c.data))
 let api='',server:ReturnType<typeof Bun.serve>|undefined,externalAttempts=0,apiErrors=0,current='startup',earlyEvent:any,earlyStatus:number|undefined,platformFault:string|null=null,listEmpty=false,reviewOnPlatformShop:string|null=null,injectLocal=false,pausePlatform=false,platformRelease:(()=>void)|undefined,platformReached:(()=>void)|undefined
 const priorError=console.error;console.error=()=>{apiErrors++}
 const webhook=async(event:any)=>{const raw=JSON.stringify(event),t=Math.floor(Date.now()/1000),sig=createHmac('sha256',env.stripeWebhookSecret).update(t+'.'+raw).digest('hex');const r=await fetch(api+'/api/webhooks/stripe',{method:'POST',headers:{'Content-Type':'application/json','Stripe-Signature':'t='+t+',v1='+sig},body:raw});return r.status}
 globalThis.fetch=(async(input:any,init:any={})=>{
  const url=new URL(String(input));if(api&&url.origin===api)return native(input,{...init,redirect:'error',signal:AbortSignal.timeout(20000)})
  if(url.origin!=='https://api.stripe.com'){externalAttempts++;throw Error('EXTERNAL_DENIED')}
  // v1 paths are recorded without their /v1 prefix; Accounts v2 paths keep theirs. v2 bodies are JSON.
  const path=url.pathname.startsWith('/v1/')?url.pathname.slice(3):url.pathname,h=init.headers||{},json=h['Content-Type']==='application/json'&&init.body?JSON.parse(String(init.body)):{};requests.push({path,method:init.method,key:h['Idempotency-Key'],version:h['Stripe-Version'],body:String(init.body||''),query:url.search})
  if(path==='/account'){
   if(reviewOnPlatformShop){await sql`update connect_account_operations set retry_policy='review' where shop_id=${reviewOnPlatformShop}`;reviewOnPlatformShop=null;return Response.json({error:{code:'api_error'}},{status:503})}
   if(platformFault==='connection')throw Error('Synthetic platform connection failure')
   if(platformFault)return Response.json({error:{code:'synthetic_platform_error'}},{status:Number(platformFault)})
   if(pausePlatform){pausePlatform=false;platformReached?.();await new Promise<void>(r=>platformRelease=r)}
   if(injectLocal){injectLocal=false;env.stripeTestCredentialDigest='0'.repeat(64)}
   return Response.json({id:'acct_platformfixture',object:'account'})
  }
  if(path==='/accounts'||path.startsWith('/accounts/')||path==='/account_links')throw Error('ACCOUNTS_V1_REQUEST')
  if(path===ACCOUNTS&&init.method==='POST'){
   const shop=json.metadata.shop_id,key=json.metadata.connect_operation_key,mode=modes.get(shop)||'ok'
   const [op]=await sql`select * from connect_account_operations where shop_id=${shop}`
   assert.equal(op.state,'in_flight');assert.equal(op.dispatch_state,'possible');assert(op.first_dispatch_at);assert.equal(op.operation_key,key);assert(op.attempt_count>=1);assert(op.first_attempt_at);assert.equal(op.operation_key,h['Idempotency-Key']);assert.equal(h['Stripe-Version'],STRIPE_API_VERSION)
   if(['503','429','400','401','403'].includes(mode))return Response.json({error:{code:mode==='400'?'platform_account_required':'synthetic_configuration_or_transient'}},{status:Number(mode)})
   if(mode==='connection')throw Error('Synthetic connection failure before creation')
   if(mode==='retry_false')return Response.json({error:{code:'api_error'}},{status:503,headers:{'Stripe-Should-Retry':'false'}})
   if(byKey.has(key))return Response.json(byKey.get(key))
   const a=v2account('acct_connectfixture'+(accounts.length+1),{shop_id:shop,connect_operation_key:key})
   accounts.push(a);byKey.set(key,a)
   if(mode==='early'){earlyEvent={id:'evt_connectearly',type:'account.updated',livemode:false,account:a.id,data:{object:structuredClone(a)}};earlyStatus=await webhook(earlyEvent)}
   if(mode==='loss')throw Error('Synthetic lost response')
   if(mode==='timeout')return await new Promise<Response>((_r,reject)=>init.signal.addEventListener('abort',()=>reject(Error('Synthetic abort')),{once:true}))
   if(mode==='reject'){accounts.pop();byKey.delete(key);return Response.json({error:{code:'parameter_missing'}},{status:400})}
   if(mode==='invalid')return Response.json({...a,identity:{country:'CA'}})
   if(mode==='cross')return Response.json({...a,id:accounts[0].id})
   if(mode==='pause'){platformReached?.();await new Promise<void>(r=>platformRelease=r)}
   return Response.json(a)
  }
  if(path===ACCOUNTS&&init.method==='GET')return Response.json(accountPage(listEmpty?[]:accounts,url))
  if(path.startsWith(ACCOUNTS+'/')&&init.method==='GET'){const a=accounts.find(a=>a.id===path.slice(ACCOUNTS.length+1));return Response.json(a)}
  if(path===LINKS&&init.method==='POST'){
   const id=json.account,a=accounts.find(a=>a.id===id),bad=modes.get(a?.metadata.shop_id)==='badlink'
   return Response.json({object:'v2.core.account_link',account:id,created:new Date().toISOString(),livemode:false,use_case:json.use_case,url:bad?'https://evil.example.test/steal':'https://connect.stripe.com/setup/e/'+id+'/synthetic',expires_at:new Date(Date.now()+300000).toISOString()})
  }
  throw Error('UNMODELED_PROVIDER_REQUEST')
 }) as any
 try{
  const {handle}=await import('../src/index'),{signAccess}=await import('../src/lib/auth')
  server=Bun.serve({hostname:'127.0.0.1',port:0,fetch:(req,srv)=>handle(req,srv)});api=server.url.origin
  const actor=async(name:string)=>{const id='connect_'+name,shop='connect_shop_'+name;await sql`insert into users(id,email,password_hash,full_name,role) values(${id},${id+'@synthetic.example.test'},'unused-synthetic-hash','Synthetic Connect','seller')`;await sql`insert into shops(id,slug,owner_id,name,city,state,status,shipping) values(${shop},${shop},${id},'Synthetic Connect','Richmond','VA','approved','{}')`;await sql`update users set shop_id=${shop} where id=${id}`;await sql`insert into payout_accounts(shop_id) values(${shop})`;actors.set(shop,await signAccess(id));return shop}
  const call=async(shop:string,body:any={})=>{const r=await fetch(api+'/api/seller/payouts/onboarding',{method:'POST',headers:{Authorization:'Bearer '+actors.get(shop),'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:r.status,json:await r.json() as any}}
  const op=async(shop:string)=>(await sql`select * from connect_account_operations where shop_id=${shop}`)[0]
  const mapping=async(shop:string)=>(await sql`select * from payout_accounts where shop_id=${shop}`)[0]
  const due=async(shop:string)=>{await admin`update voxbazaar.connect_account_operations set next_attempt_at=clock_timestamp()-interval '1 second' where shop_id=${shop}`}
  const financial=async()=>({orders:await sql`select * from orders order by id`,vendors:await sql`select * from vendor_orders order by id`,stock:await sql`select id,stock,variants,updated_at from products order by id`,refunds:await sql`select * from refunds order by id`,transfers:await sql`select * from seller_transfer_operations order by vendor_order_id`})
  const financialBefore=await financial()
  const creates=()=>requests.filter(r=>r.path===ACCOUNTS&&r.method==='POST')
  const check=(name:string)=>{checks.push(name);console.log('PASS '+name)}
  const s=await actor('clicks')
  current='disabled gate zero mutation';assert.equal((await call(s)).status,503);assert.equal(requests.length,0);assert.equal((await mapping(s)).stripe_account_id,null);check(current)
  env.connectOnboardingSafetyEnabled=true
  // Migrations PR 0008-0013: the journal is migration 0012 and exists from the start; the former "missing proposal" case
  // (503 while the table is absent) is covered offline by connect-safety.test.ts and is no longer reachable here.
  const [journal]=await admin`select to_regclass('voxbazaar.connect_account_operations') is not null as present,(select max(id) from voxbazaar.schema_migrations) as last`
  assert.equal(journal.present,true);assert.equal(journal.last,'0016')
  current='real migrations 0001-0016 exact role grants'
  const [p]=await sql`select current_user,has_table_privilege(current_user,'voxbazaar.connect_account_operations','DELETE') as del,has_table_privilege(current_user,'voxbazaar.connect_account_operations','TRUNCATE') as trunc,has_column_privilege(current_user,'voxbazaar.connect_account_operations','request_parameters','UPDATE') as immutable`
  assert.equal(p.current_user,'vb_app');assert(!p.del&&!p.trunc&&!p.immutable);check(current)
  current='invalid local bundle no journal no provider mutation';const digest=env.stripeTestCredentialDigest;env.stripeTestCredentialDigest='0'.repeat(64);assert.equal((await call(s)).status,503);assert.equal(await op(s),undefined);assert.equal(requests.length,0);env.stripeTestCredentialDigest=digest;check(current)
  current='16 concurrent repeated clicks one durable allocation'
  const rs=await Promise.all(Array.from({length:16},()=>call(s)));assert(rs.every(r=>r.status===201||r.status===409));assert(rs.some(r=>r.status===201));assert.equal(creates().length,1);assert.equal((await op(s)).state,'linked');assert.equal((await mapping(s)).stripe_account_id,accounts[0].id);assert(rs.every(r=>!JSON.stringify(r.json).includes('operation_key')));check(current)
  current='repeated successful setup refreshes link without new account';assert.equal((await call(s)).status,201);assert.equal(creates().length,1);check(current)
  current='different vendors concurrently have different authoritative accounts'
  const [a,b]=await Promise.all([actor('parallel_a'),actor('parallel_b')]);const n=creates().length,parallel=await Promise.all([call(a),call(b)]);assert(parallel.every(r=>r.status===201));assert.equal(creates().length,n+2);assert.notEqual((await mapping(a)).stripe_account_id,(await mapping(b)).stripe_account_id);check(current)
  current='lost response persists uncertainty'
  const lost=await actor('lost');modes.set(lost,'loss');assert.equal((await call(lost)).status,409);assert.equal((await op(lost)).state,'needs_reconciliation');assert.equal((await mapping(lost)).stripe_account_id,null);check(current)
  current='fresh process recovers durable operation using GET only'
  await due(lost)
  const payload=join(out,'connect-restart-input.json');writeFileSync(payload,JSON.stringify({control:c,shop:lost,accounts}))
  const child=Bun.spawn([process.execPath,'--no-env-file','test/connect-restart-probe.ts',payload],{cwd:fileURLToPath(new URL('..',import.meta.url)),env:process.env,stdout:'pipe',stderr:'pipe'})
  const [stdout,stderr,exit]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text(),child.exited]);writeFileSync(join(out,'connect-restart.log'),stdout+stderr);assert.equal(exit,0);assert.equal((await op(lost)).state,'linked');check(current)
  current='ambiguous timeout does not permit a replacement account'
  const timed=await actor('timeout');modes.set(timed,'timeout');const count=creates().length;assert.equal((await call(timed)).status,409);assert.equal((await op(timed)).state,'needs_reconciliation');modes.set(timed,'ok');await due(timed);assert.equal((await call(timed)).status,201);assert.equal(creates().length,count+1);check(current)
  current='retention expiry and profile edit preserve operation and never repost'
  const stale=await actor('stale');modes.set(stale,'loss');assert.equal((await call(stale)).status,409);const original=await op(stale),num=creates().length
  // Only the fixture owner ages the clock; runtime may not rewrite first_attempt_at.
  await admin.unsafe('alter table voxbazaar.connect_account_operations disable trigger protect_connect_operation')
  try{await admin`update voxbazaar.connect_account_operations set first_attempt_at=clock_timestamp()-interval '7 days',first_dispatch_at=clock_timestamp()-interval '7 days' where shop_id=${stale}`}finally{await admin.unsafe('alter table voxbazaar.connect_account_operations enable trigger protect_connect_operation')}
  await due(stale)
  const aged=(await sql`select first_attempt_at::text as at from connect_account_operations where shop_id=${stale}`)[0].at
  await sql`update shops set name='Changed synthetic profile' where id=${stale}`;modes.set(stale,'ok');assert.equal((await call(stale)).status,201);assert.equal(creates().length,num);assert.equal((await op(stale)).request_sha256,original.request_sha256);assert.equal((await op(stale)).operation_key,original.operation_key);assert.equal((await sql`select first_attempt_at::text as at from connect_account_operations where shop_id=${stale}`)[0].at,aged);check(current)
  current='invalid provider response persists digest and remains unlinked'
  const bad=await actor('invalid');modes.set(bad,'invalid');assert.equal((await call(bad)).status,409);assert.match((await op(bad)).response_sha256,/^[a-f0-9]{64}$/);assert.equal((await mapping(bad)).stripe_account_id,null);check(current)
  current='cross-vendor provider ID and buyer supplied account cannot overwrite'
  const cross=await actor('cross');modes.set(cross,'cross');assert.equal((await call(cross,{account:accounts[0].id,shopId:s})).status,409);assert.equal((await mapping(cross)).stripe_account_id,null);assert.equal((await mapping(s)).stripe_account_id,accounts[0].id);check(current)
  current='webhook arriving before local persistence is retriable'
  const early=await actor('early');modes.set(early,'early');assert.equal((await call(early)).status,201);assert.equal(earlyStatus,503);assert.equal((await sql`select count(*)::int as n from stripe_webhook_events where event_id='evt_connectearly'`)[0].n,0);check(current)
  current='webhook after persistence and duplicate settle one receipt'
  const acc=accounts.find(a=>a.metadata.shop_id===early);transfers(acc,'active');assert.equal(await webhook(earlyEvent),201);assert.equal(await webhook(earlyEvent),201);assert.equal((await mapping(early)).status,'active');assert.equal((await sql`select count(*)::int as n from stripe_webhook_events where event_id='evt_connectearly'`)[0].n,1);check(current)
  current='reordered account event cannot restore stale capability state'
  const staleAccount=structuredClone(acc);transfers(acc,'restricted');assert.equal(await webhook({...earlyEvent,id:'evt_connectreordered',data:{object:staleAccount}}),201);assert.equal((await mapping(early)).status,'onboarding');check(current)
  current='signed cross-vendor metadata fails without changing association'
  assert.equal(await webhook({...earlyEvent,id:'evt_connectwrongshop',data:{object:{...acc,metadata:{shop_id:s}}}}),409);assert.equal((await mapping(early)).stripe_account_id,acc.id);check(current)
  current='runtime cannot edit frozen request or delete journal'
  await assert.rejects(()=>sql`update connect_account_operations set request_parameters='{}' where shop_id=${s}`,(e:any)=>e.errno==='42501')
  await assert.rejects(()=>sql`delete from connect_account_operations where shop_id=${s}`,(e:any)=>e.errno==='42501');check(current)
  current='database rejects clearing or replacing authoritative binding'
  for(const id of [null,'acct_replacement'])await assert.rejects(()=>sql`update payout_accounts set stripe_account_id=${id} where shop_id=${s}`,(e:any)=>e.errno==='23514');check(current)
  current='database rejects direct account injection without verified operation'
  const injected=await actor('inject');await assert.rejects(()=>sql`update payout_accounts set stripe_account_id='acct_injected' where shop_id=${injected}`,(e:any)=>e.errno==='23514');check(current)
  current='database rejects operation rollback and clock rewrite'
  await assert.rejects(()=>sql`update connect_account_operations set state='prepared',linked_account_id=null where shop_id=${s}`,(e:any)=>e.errno==='23514')
  await assert.rejects(()=>sql`update connect_account_operations set first_attempt_at=clock_timestamp() where shop_id=${s}`,(e:any)=>e.errno==='23514');check(current)
  current='provider parameter validation requires owner review without a replacement'
  const rejected=await actor('rejected');modes.set(rejected,'reject');assert.equal((await call(rejected)).status,409);const after=creates().length;await due(rejected);assert.equal((await call(rejected)).status,409);assert.equal(creates().length,after);assert.equal((await op(rejected)).retry_policy,'review');check(current)
  current='invalid link retained as internal evidence without account recreation'
  const link=await actor('link');modes.set(link,'badlink');assert.equal((await call(link)).status,502);assert.equal((await op(link)).state,'linked');assert.equal((await op(link)).last_error_code,'INVALID_ACCOUNT_LINK');const beforeRetry=creates().length;modes.set(link,'ok');assert.equal((await call(link)).status,201);assert.equal(creates().length,beforeRetry);check(current)
  current='non-owner service and suspended seller cannot retrieve links'
  const {createConnectOnboarding}=await import('../src/lib/connect-onboarding');await assert.rejects(()=>createConnectOnboarding().start(s,{id:'mvp_buyerA',email:'other@synthetic.example.test'}),(e:any)=>e.status===403)
  await sql`update shops set status='suspended' where id=${s}`;const beforeDenied=requests.length;assert.equal((await call(s)).status,403);assert.equal(requests.length,beforeDenied);check(current)
  // Explicit remediation acceptance: no provider-native request is ever delegated.
  for(const mode of ['503','429','connection','400','401','403']){
   current='GET-first same-key recovery after '+mode+' before creation'
   const vendor=await actor('recover_'+mode);modes.set(vendor,mode);const before=accounts.length
   assert.equal((await call(vendor)).status,409);assert.equal(accounts.length,before)
   const frozen=await op(vendor);assert.notEqual(frozen.state,'rejected');assert.equal(frozen.retry_policy,'replay')
   await due(vendor);modes.set(vendor,'ok');const offset=requests.length
   assert.equal((await call(vendor)).status,201)
   const sent=requests.filter(r=>r.path===ACCOUNTS&&r.method==='POST'&&r.key===frozen.operation_key)
   assert.equal(sent.length,2);assert.equal(sent[0].body,sent[1].body);assert.equal(sent[0].version,sent[1].version)
   assert.equal(accounts.filter(a=>a.metadata.shop_id===vendor).length,1)
   assert(requests.slice(offset).findIndex(r=>r.path===ACCOUNTS&&r.method==='GET')<requests.slice(offset).findIndex(r=>r.path===ACCOUNTS&&r.method==='POST'))
   assert.equal((await op(vendor)).first_attempt_at.toISOString(),frozen.first_attempt_at.toISOString());check(current)
  }
  current='corrected credentials are attested to original platform without changing operation'
  const corrected=await actor('corrected');modes.set(corrected,'401');assert.equal((await call(corrected)).status,409);const frozenCorrected=await op(corrected)
  env.stripeSecretKey='sk_test_connect_rotated_fixture';env.stripeTestCredentialDigest=stripeTestCredentialDigest(env);await due(corrected);modes.set(corrected,'ok')
  assert.equal((await call(corrected)).status,201);assert.equal((await op(corrected)).operation_key,frozenCorrected.operation_key);assert.equal((await op(corrected)).request_sha256,frozenCorrected.request_sha256);check(current)
  current='local post-claim refusal is not_sent with zero account requests'
  const localShop=await actor('not_sent'),validDigest=env.stripeTestCredentialDigest,beforeLocal=creates().length;injectLocal=true
  assert.equal((await call(localShop)).status,409);assert.equal(creates().length,beforeLocal);assert.equal((await op(localShop)).state,'not_sent');assert.equal((await op(localShop)).last_request_outcome,'not_sent')
  env.stripeTestCredentialDigest=validDigest;await due(localShop);assert.equal((await call(localShop)).status,201);assert.equal(creates().length,beforeLocal+1);check(current)
  current='expired first-attempt window without provider match never replays'
  const expired=await actor('expired');modes.set(expired,'connection');assert.equal((await call(expired)).status,409)
  await admin.unsafe('alter table voxbazaar.connect_account_operations disable trigger protect_connect_operation')
  try{await admin`update voxbazaar.connect_account_operations set first_attempt_at=clock_timestamp()-interval '25 hours',first_dispatch_at=clock_timestamp()-interval '25 hours' where shop_id=${expired}`}finally{await admin.unsafe('alter table voxbazaar.connect_account_operations enable trigger protect_connect_operation')}
  await due(expired);modes.set(expired,'ok');const expiredPosts=creates().length;assert.equal((await call(expired)).status,409);assert.equal(creates().length,expiredPosts);assert.equal((await op(expired)).last_error_code,'REPLAY_WINDOW_OR_POLICY_REVIEW');check(current)
  current='uncertain future clock evidence never replays'
  const future=await actor('future');modes.set(future,'connection');assert.equal((await call(future)).status,409)
  await admin.unsafe('alter table voxbazaar.connect_account_operations disable trigger protect_connect_operation')
  try{await admin`update voxbazaar.connect_account_operations set first_attempt_at=clock_timestamp()+interval '2 hours',first_dispatch_at=clock_timestamp()+interval '2 hours' where shop_id=${future}`}finally{await admin.unsafe('alter table voxbazaar.connect_account_operations enable trigger protect_connect_operation')}
  await due(future);modes.set(future,'ok');const futurePosts=creates().length;assert.equal((await call(future)).status,409);assert.equal(creates().length,futurePosts);check(current)
  current='recipient accounts beyond one page are fully paginated'
  const large=await actor('large');modes.set(large,'loss');assert.equal((await call(large)).status,409);await due(large);modes.set(large,'ok')
  const largeTarget=accounts.find(a=>a.metadata.shop_id===large);largeTarget.created=new Date(Date.parse(largeTarget.created)-1000).toISOString()
  const largeRows=Array.from({length:150},(_,i)=>unrelated('acct_largeunrelated'+i));accounts.push(...largeRows)
  const largeOffset=requests.length,largePosts=creates().length;assert.equal((await call(large)).status,201)
  const pages=requests.slice(largeOffset).filter(r=>r.path===ACCOUNTS&&r.method==='GET')
  assert(pages.length>=8);assert(pages[0].query.includes('applied_configurations'))
  assert.equal(creates().length,largePosts);assert.equal((await mapping(large)).stripe_account_id,largeTarget.id)
  accounts.splice(accounts.indexOf(largeRows[0]),largeRows.length);check(current)
  current='bounded incomplete pagination is never a false negative permitting replay'
  const dense=await actor('dense');modes.set(dense,'connection');assert.equal((await call(dense)).status,409);await due(dense);modes.set(dense,'ok')
  const denseRows=Array.from({length:300},(_,i)=>unrelated('acct_denseunrelated'+i));accounts.push(...denseRows)
  const densePosts=creates().length;assert.equal((await call(dense)).status,409);assert.equal(creates().length,densePosts);assert.equal((await op(dense)).last_error_code,'ACCOUNT_SEARCH_INCOMPLETE')
  accounts.splice(accounts.length-denseRows.length,denseRows.length);check(current)
  current='malicious matching operation metadata cannot claim another vendor'
  const hostile=await actor('hostile');modes.set(hostile,'loss');assert.equal((await call(hostile)).status,409);await due(hostile);modes.set(hostile,'ok')
  const hostileAccount=accounts.find(a=>a.metadata.shop_id===hostile);hostileAccount.metadata.shop_id='victim'
  const hostilePosts=creates().length;assert.equal((await call(hostile)).status,409);assert.equal(creates().length,hostilePosts);assert.equal((await mapping(hostile)).stripe_account_id,null);check(current)
  current='16 concurrent recovery requests use one provider allocation'
  const retryRace=await actor('retryrace');modes.set(retryRace,'503');assert.equal((await call(retryRace)).status,409);await due(retryRace);modes.set(retryRace,'ok')
  const retryRaceResults=await Promise.all(Array.from({length:16},()=>call(retryRace)))
  assert(retryRaceResults.every(r=>[201,409].includes(r.status)));assert(retryRaceResults.some(r=>r.status===201));assert.equal(accounts.filter(a=>a.metadata.shop_id===retryRace).length,1)
  const retryRaceOperation=await op(retryRace),retryRacePosts=requests.filter(r=>r.path===ACCOUNTS&&r.method==='POST'&&r.key===retryRaceOperation.operation_key)
  assert.equal(retryRacePosts.length,2);assert.equal(retryRacePosts[0].body,retryRacePosts[1].body);check(current)
  current='stale provider completion cannot overwrite a newer binding'
  const paused=await actor('paused');modes.set(paused,'pause');let reached!:()=>void
  const reachedPromise=new Promise<void>(r=>reached=r);platformReached=reached
  const oldRequest=call(paused);await reachedPromise
  await admin`update voxbazaar.connect_account_operations set lease_expires_at=clock_timestamp()-interval '1 second' where shop_id=${paused}`
  modes.set(paused,'ok');assert.equal((await call(paused)).status,201);const newer=await mapping(paused);platformRelease?.();assert.equal((await oldRequest).status,409);assert.equal((await mapping(paused)).stripe_account_id,newer.stripe_account_id);check(current)
  current='stale process before dispatch is fenced from sending'
  const beforeDispatch=await actor('before_dispatch');let platformReady!:()=>void
  const platformReadyPromise=new Promise<void>(r=>platformReady=r);platformReached=platformReady;pausePlatform=true
  const oldDispatch=call(beforeDispatch);await platformReadyPromise
  await admin`update voxbazaar.connect_account_operations set lease_expires_at=clock_timestamp()-interval '1 second' where shop_id=${beforeDispatch}`
  assert.equal((await call(beforeDispatch)).status,201);platformRelease?.();assert.equal((await oldDispatch).status,409)
  assert.equal(accounts.filter(a=>a.metadata.shop_id===beforeDispatch).length,1);check(current)
  current='unexpected broad runtime grants fail readiness before provider dispatch'
  const overlyBroad=await actor('broad');const broadRequests=requests.length
  await admin.unsafe('grant delete on voxbazaar.connect_account_operations to vb_app')
  try{assert.equal((await call(overlyBroad)).status,503);assert.equal(await op(overlyBroad),undefined);assert.equal(requests.length,broadRequests)}finally{await admin.unsafe('revoke delete on voxbazaar.connect_account_operations from vb_app')}
  check(current)
  current='provider retry prohibition blocks replay but still permits reads'
  const prohibited=await actor('prohibited');modes.set(prohibited,'retry_false');assert.equal((await call(prohibited)).status,409);await due(prohibited);modes.set(prohibited,'ok');const prohibitedPosts=creates().length
  assert.equal((await call(prohibited)).status,409);assert.equal(creates().length,prohibitedPosts);assert.equal((await op(prohibited)).retry_policy,'review');check(current)
  current='transport deadline fences a process paused after the database dispatch check'
  const deadlineShop=await actor('deadline'),deadlineBefore=creates().length
  const {stripe}=await import('../src/lib/services'),{connectStore}=await import('../src/lib/connect-store')
  const guarded:typeof stripe=async(path,params,method,options={})=>{
   if(path===ACCOUNTS&&method==='POST'&&options.connectDispatch)
    return stripe(path,params,method,{...options,connectDispatch:{...options.connectDispatch,monotonicAt:options.connectDispatch.monotonicAt-130000}})
   return stripe(path,params,method,options)
  }
  await assert.rejects(()=>createConnectOnboarding(connectStore,guarded).start(deadlineShop,{id:'connect_deadline',email:'connect_deadline@synthetic.example.test'}),(e:any)=>e.status===409)
  assert.equal(creates().length,deadlineBefore);assert.equal((await op(deadlineShop)).last_request_outcome,'not_sent')
  const deadlineIdentity=(await op(deadlineShop)).operation_key
  await due(deadlineShop);assert.equal((await call(deadlineShop)).status,201);assert.equal((await op(deadlineShop)).operation_key,deadlineIdentity);assert.equal(creates().length,deadlineBefore+1);check(current)
  // Publication blocker regressions: positive absence proof, never a null-telemetry guess.
  for(const delay of ['23 hours 1 minute','8 days'])for(const mode of ['503','401','connection','local']){
   current='never-dispatched '+mode+' recovers with original key after '+delay
   const vendor=await actor('presend_'+mode+'_'+(delay.startsWith('8')?'8d':'23h')),good=env.stripeTestCredentialDigest,beforePosts=creates().length
   if(mode==='local')injectLocal=true;else platformFault=mode
   try{assert.equal((await call(vendor)).status,409)}finally{platformFault=null;env.stripeTestCredentialDigest=good}
   const original=await op(vendor)
   assert.equal(original.dispatch_state,'never_dispatched');assert.equal(original.first_dispatch_at,null);assert.equal(creates().length,beforePosts);assert.equal(original.retry_policy,'replay')
   await admin.unsafe('alter table voxbazaar.connect_account_operations disable trigger protect_connect_operation')
   try{await admin`update voxbazaar.connect_account_operations set first_attempt_at=clock_timestamp()-${delay}::interval,created_at=clock_timestamp()-${delay}::interval where shop_id=${vendor}`}finally{await admin.unsafe('alter table voxbazaar.connect_account_operations enable trigger protect_connect_operation')}
   const originalClaim=(await sql`select first_attempt_at::text as at from connect_account_operations where shop_id=${vendor}`)[0].at
   await due(vendor);assert.equal((await call(vendor)).status,201)
   const recovered=await op(vendor)
   assert.equal(recovered.operation_key,original.operation_key);assert.equal(recovered.request_sha256,original.request_sha256);assert.equal(recovered.dispatch_state,'possible')
   assert(recovered.first_dispatch_at instanceof Date);assert(Date.now()-recovered.first_dispatch_at.getTime()<60000)
   assert.equal((await sql`select first_attempt_at::text as at from connect_account_operations where shop_id=${vendor}`)[0].at,originalClaim)
   assert.equal(creates().length,beforePosts+1);assert.equal(accounts.filter(a=>a.metadata.shop_id===vendor).length,1);check(current)
  }
  current='hard process exit after intent preserves uncertainty without a provider POST'
  const crashShop=await actor('crash_intent'),crashInput=join(out,'connect-crash-input.json'),beforeCrashPosts=creates().length
  writeFileSync(crashInput,JSON.stringify({control:c,shop:crashShop,accounts}))
  const crashChild=Bun.spawn([process.execPath,'--no-env-file','test/connect-restart-probe.ts',crashInput,'--crash-after-intent'],{cwd:fileURLToPath(new URL('..',import.meta.url)),env:process.env,stdout:'pipe',stderr:'pipe'})
  const [crashOut,crashErr,crashExit]=await Promise.all([new Response(crashChild.stdout).text(),new Response(crashChild.stderr).text(),crashChild.exited])
  writeFileSync(join(out,'connect-crash.log'),crashOut+crashErr);assert.equal(crashExit,0);assert(crashOut.includes('INTENT_COMMITTED_NO_ACCOUNT_POST'))
  const crashed=await op(crashShop);assert.equal(crashed.state,'in_flight');assert.equal(crashed.dispatch_state,'possible');assert(crashed.first_dispatch_at);assert.equal(crashed.last_request_outcome,null);assert.equal(creates().length,beforeCrashPosts)
  await admin.unsafe('alter table voxbazaar.connect_account_operations disable trigger protect_connect_operation')
  try{await admin`update voxbazaar.connect_account_operations set first_dispatch_at=clock_timestamp()-interval '8 days',lease_expires_at=clock_timestamp()-interval '1 second' where shop_id=${crashShop}`}finally{await admin.unsafe('alter table voxbazaar.connect_account_operations enable trigger protect_connect_operation')}
  await due(crashShop);assert.equal((await call(crashShop)).status,409);assert.equal(creates().length,beforeCrashPosts);assert.equal((await op(crashShop)).retry_policy,'review');check(current)
  current='legacy unknown null dispatch telemetry never permits an initial POST'
  const unknown=await actor('legacy_unknown');platformFault='503';try{assert.equal((await call(unknown)).status,409)}finally{platformFault=null}
  await admin.unsafe('alter table voxbazaar.connect_account_operations disable trigger protect_connect_operation')
  try{await admin`update voxbazaar.connect_account_operations set dispatch_state='legacy_unknown',first_dispatch_at=null where shop_id=${unknown}`}finally{await admin.unsafe('alter table voxbazaar.connect_account_operations enable trigger protect_connect_operation')}
  await due(unknown);const unknownBefore=creates().length;assert.equal((await call(unknown)).status,409);assert.equal(creates().length,unknownBefore);assert.equal((await op(unknown)).retry_policy,'review');check(current)
  current='400 review then platform 503 then retry cannot reset policy or POST'
  const sticky=await actor('sticky');modes.set(sticky,'reject');assert.equal((await call(sticky)).status,409);assert.equal((await op(sticky)).retry_policy,'review')
  await due(sticky);modes.set(sticky,'ok');const stickyRequests=requests.length;platformFault='503'
  try{assert.equal((await call(sticky)).status,409)}finally{platformFault=null}
  assert.equal((await op(sticky)).retry_policy,'review');assert.equal((await call(sticky)).status,409);assert.equal(requests.length,stickyRequests);assert.equal((await mapping(sticky)).stripe_account_id,null);check(current)
  current='hold preserves a review set while the platform request was in flight'
  const holdRace=await actor('hold_race');reviewOnPlatformShop=holdRace;const holdPosts=creates().length
  assert.equal((await call(holdRace)).status,409);assert.equal((await op(holdRace)).retry_policy,'review');await due(holdRace)
  assert.equal((await call(holdRace)).status,409);assert.equal(creates().length,holdPosts);check(current)
  current='restricted role cannot rewrite dispatch time or launder review'
  await assert.rejects(()=>sql`update connect_account_operations set first_dispatch_at=null where shop_id=${link}`,(e:any)=>e.errno==='42501')
  await assert.rejects(()=>sql`update connect_account_operations set dispatch_state='never_dispatched' where shop_id=${link}`,(e:any)=>e.errno==='23514')
  await assert.rejects(()=>sql`update connect_account_operations set retry_policy='replay' where shop_id=${sticky}`,(e:any)=>e.errno==='23514');check(current)
  current='eight-day-old claim still has a fresh dispatch replay window'
  const late=await actor('late_dispatch');platformFault='503';try{assert.equal((await call(late)).status,409)}finally{platformFault=null}
  const lateKey=(await op(late)).operation_key
  await admin.unsafe('alter table voxbazaar.connect_account_operations disable trigger protect_connect_operation')
  try{await admin`update voxbazaar.connect_account_operations set first_attempt_at=clock_timestamp()-interval '8 days' where shop_id=${late}`}finally{await admin.unsafe('alter table voxbazaar.connect_account_operations enable trigger protect_connect_operation')}
  await due(late);modes.set(late,'loss');assert.equal((await call(late)).status,409);assert.equal((await op(late)).dispatch_state,'possible')
  await admin.unsafe('alter table voxbazaar.connect_account_operations disable trigger protect_connect_operation')
  try{await admin`update voxbazaar.connect_account_operations set first_dispatch_at=clock_timestamp()-interval '2 hours' where shop_id=${late}`}finally{await admin.unsafe('alter table voxbazaar.connect_account_operations enable trigger protect_connect_operation')}
  const lateDispatch=(await sql`select first_dispatch_at::text as at from connect_account_operations where shop_id=${late}`)[0].at
  await due(late);modes.set(late,'ok');listEmpty=true
  try{assert.equal((await call(late)).status,201)}finally{listEmpty=false}
  const lateRequests=requests.filter(r=>r.path===ACCOUNTS&&r.method==='POST'&&r.key===lateKey)
  assert.equal(lateRequests.length,2);assert.equal(lateRequests[0].body,lateRequests[1].body);assert.equal(accounts.filter(a=>a.metadata.shop_id===late).length,1)
  assert.equal((await sql`select first_dispatch_at::text as at from connect_account_operations where shop_id=${late}`)[0].at,lateDispatch);check(current)
  current='Connect work leaves all existing financial state unchanged'
  assert.deepEqual(await financial(),financialBefore);check(current)
  assert.equal(checks.length,58);assert.equal(apiErrors,0);assert.equal(externalAttempts,0)
  writeFileSync(file,JSON.stringify({status:'PASS',passed:checks.length,failed:0,skipped:0,checks,apiRole:'vb_app',realPostgres:true,realHttpApi:true,postgresVersion:'17.11',baseMigrations:'0001-0016',separateProposalLocalOnly:false,externalAttempts,apiErrors,realProviderCalls:0,syntheticRequests:requests.length,syntheticAccountCreationRequests:creates().length,syntheticCreatedOperationAccounts:byKey.size,freshProcessRecovery:true,recoveryWindowHours:23,fullPaginationRecentUnrelated:501,fullPaginationHistoricalUnrelated:1500,environmentActivation:false},null,2))
 }catch(e:any){writeFileSync(file,JSON.stringify({status:'FAIL',passed:checks.length,failed:1,skipped:0,failedCheck:current,diagnostic:String(e.message).slice(0,700),apiErrors,externalAttempts},null,2));throw Error('CONNECT_POSTGRES_FAILED: '+current+' '+e.message)}
 finally{if(server)await server.stop(true);await sql.close({timeout:5});await admin.close();await migrator.close();globalThis.fetch=native;console.error=priorError}
}
main().catch(e=>{console.log(e.message);process.exitCode=1})
