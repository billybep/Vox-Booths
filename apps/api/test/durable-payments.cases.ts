import { beforeEach, describe, expect, mock, test } from 'bun:test'
import { stripeTestCredentialDigest } from '../src/lib/stripe-test-config'
import { MemoryPaymentStore } from './helpers/payment-memory-store'
import type { PaymentTransaction } from '../src/lib/payment-store'

const store=new MemoryPaymentStore()
const config:any={ nodeEnv:'test',paymentSafetyEnabled:true,stripeSecretKey:'sk_test_unit_fixture',stripeWebhookSecret:'whsec_unit_fixture',
  jwtSecret:'unit-only',accessTtlSec:900,corsOrigins:['http://test'],webUrl:'http://test',s3:{bucket:''},resendApiKey:'' }
Object.assign(config,{stripeTestPublishableKey:'pk_test_unit_fixture',stripeTestAccountId:'acct_fixture'});config.stripeTestCredentialDigest=stripeTestCredentialDigest(config)
mock.module('../src/lib/env',()=>({env:config}))
let rawTx:PaymentTransaction|null=null
const rawCalls:string[]=[]
const sql:any=(strings:TemplateStringsArray,...values:any[])=>{
  const text=strings.join('?').replace(/\s+/g,' ').trim()
  if(!text || text==="p.status = 'published' and s.status = 'approved'")return {fragment:text}
  rawCalls.push(text)
  if(!rawTx)throw new Error('Real DB access is forbidden; raw SQL outside fixture transaction')
  if(text.startsWith('select * from orders where id'))return rawTx.lockOrder(values[0]).then(r=>r?[r]:[])
  if(text.startsWith('select * from vendor_orders where id'))return rawTx.lockVendorOrder(values[0]).then(r=>r?[r]:[])
  if(text.startsWith('select * from seller_transfer_operations'))return rawTx.operation(values[0]).then(r=>r?[r]:[])
  if(text.startsWith('select coalesce(sum(amount_cents)'))return rawTx.refundTotal(values[0]).then(total=>[{total}])
  if(text.startsWith('update orders set payment'))return rawTx.payment(values[1],values[0]).then(()=>[])
  if(text.startsWith('insert into refunds')){store.data.refunds.set(values[2],(store.data.refunds.get(values[2])||0)+values[3]);return Promise.resolve([])}
  throw new Error('Unexpected fixture SQL: '+text)
}
sql.begin=(fn:any)=>store.transaction(async tx=>{rawTx=tx;try{return await fn(sql)}finally{rawTx=null}})
sql.unsafe=()=>{throw new Error('Raw SQL execution forbidden')}
mock.module('../src/lib/db',()=>({sql,uid:()=>crypto.randomUUID(),audit:async(actor:string,action:string)=>{if(!rawTx)throw new Error('Audit outside transaction');await rawTx.audit(actor,action)},getSettings:async()=>({}),DEFAULT_SETTINGS:{},textArray:(v:any)=>v,j:(v:any)=>v}))
const realRepo=await import('../src/lib/payment-store')
const SqlPaymentTransaction=realRepo.SqlPaymentTransaction
mock.module('../src/lib/payment-store',()=>({paymentStore:store,SqlPaymentTransaction}))

const providerTransfers:any[]=[]
const requests:{method:string;url:URL;init:RequestInit}[]=[]
let accountState:any
// A v2 account read (include=configuration.recipient,requirements) as Stripe returns it.
const v2Account=(transfers:string,payouts='active')=>({id:'acct_fixture',object:'v2.core.account',applied_configurations:['recipient'],dashboard:'express',created:'2026-12-01T00:00:00.000Z',metadata:{},
  configuration:{recipient:{applied:true,capabilities:{stripe_balance:{stripe_transfers:{status:transfers,status_details:[]},payouts:{status:payouts,status_details:[]}}}}},requirements:{entries:[]}})
const transferFromBody=(init:RequestInit)=>{
  const f=new URLSearchParams(String(init.body))
  return {id:'tr_fixture_'+(providerTransfers.length+1),object:'transfer',amount:Number(f.get('amount')),currency:f.get('currency'),destination:f.get('destination'),source_transaction:f.get('source_transaction'),
    transfer_group:f.get('transfer_group'),livemode:false,reversed:false,amount_reversed:0,
    metadata:{vendor_order_id:f.get('metadata[vendor_order_id]'),operation_key:f.get('metadata[operation_key]')}}
}
const providerRefunds:any[]=[]
const refundFromBody=(init:RequestInit,status='succeeded')=>{
  const f=new URLSearchParams(String(init.body))
  return {id:'re_fixture_'+(providerRefunds.length+1),object:'refund',status,amount:Number(f.get('amount')),payment_intent:f.get('payment_intent'),
    metadata:{order_id:f.get('metadata[order_id]'),vendor_order_id:f.get('metadata[vendor_order_id]'),refund_key:f.get('metadata[refund_key]')}}
}
const response=(body:any,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}})
async function defaultTransport(url:URL,init:RequestInit):Promise<Response>{
  if(url.pathname==='/v1/transfers' && init.method==='POST'){
    expect(store.inTransaction()).toBe(false)
    const transfer=transferFromBody(init);providerTransfers.push(transfer);return response(transfer)
  }
  if(url.pathname==='/v1/transfers' && init.method==='GET'){
    expect(store.inTransaction()).toBe(false)
    return response({object:'list',data:providerTransfers,has_more:false})
  }
  if(url.pathname==='/v2/core/accounts/acct_fixture' && init.method==='GET')return response(accountState)
  if(url.pathname==='/v1/refunds' && init.method==='POST'){
    expect(store.inTransaction()).toBe(false)
    const refund=refundFromBody(init);providerRefunds.push(refund);return response(refund)
  }
  if(url.pathname==='/v1/refunds' && init.method==='GET'){
    expect(store.inTransaction()).toBe(false)
    return response({object:'list',data:providerRefunds.filter(r=>r.payment_intent===url.searchParams.get('payment_intent')),has_more:false})
  }
  throw new Error('Unexpected mocked provider URL: '+url.pathname)
}
let transport=defaultTransport
const fakeFetch=mock(async(input:any,init:RequestInit={})=>{
  const url=new URL(String(input));expect(url.origin).toBe('https://api.stripe.com')
  expect((init.headers as any).Authorization).toBe('Bearer sk_test_unit_fixture')
  requests.push({method:init.method||'GET',url,init})
  return transport(url,init)
})
globalThis.fetch=fakeFetch as unknown as typeof fetch
const {verifyStripeSignature,verifyStripeWebhook,stripe,StripeRequestError}=await import('../src/lib/services')
const {createSellerTransferService}=await import('../src/lib/transfers')
const {createStripeWebhookProcessor}=await import('../src/lib/stripe-webhooks')
const {refundVendorOrder}=await import('../src/routes/seller')
const {createRefundService}=await import('../src/lib/refunds')
const {assertFulfillablePayment}=await import('../src/lib/payment-policy')
const {handle}=await import('../src/index')
const notify=mock(async(_id:string)=>{})
let transfers=createSellerTransferService(store,stripe,()=>store.clock)
let webhook=createStripeWebhookProcessor(store,verifyStripeSignature,notify,()=>store.clock,stripe)

function fixtures(status='requires_payment'){
  store.data.orders.set('order-fixture',{id:'order-fixture',email:'buyer@example.test',total_cents:1160,payment:{provider:'stripe',intentId:'pi_fixture',status,...(status==='paid'?{chargeId:'ch_fixture'}:{})}})
  store.data.vendors.set('vo-fixture',{id:'vo-fixture',order_id:'order-fixture',shop_id:'shop-fixture',status:status==='paid'?'delivered':'awaiting_shipment',
    payout_cents:1050,subtotal_cents:1000,shipping_cents:100,tax_cents:60,history:[],items:[{productId:'product-fixture',quantity:1}]})
  store.data.accounts.set('shop-fixture',{shop_id:'shop-fixture',status:'active',stripe_account_id:'acct_fixture',shop_status:'approved'})
  store.data.stock.set('product-fixture',4)
}
function event(type='payment_intent.succeeded',id='evt_fixture'){
  return {id,type,livemode:false,data:{object:{id:'pi_fixture',amount:1160,amount_received:1160,currency:'usd',latest_charge:'ch_fixture',metadata:{order_id:'order-fixture'},
    status:type.endsWith('succeeded')?'succeeded':type.endsWith('canceled')?'canceled':'requires_payment_method'}}}
}
async function signature(raw:string,t=String(Math.floor(Date.now()/1000)),secret=config.stripeWebhookSecret){
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign'])
  const sig=Buffer.from(await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(t+'.'+raw))).toString('hex')
  return `t=${t},v1=${sig}`
}
async function deliver(e:any,processor=webhook){const raw=JSON.stringify(e);return processor(raw,await signature(raw))}
async function queue(){await store.transaction(async tx=>{const o=await tx.lockOrder('order-fixture');const vo=await tx.lockVendorOrder('vo-fixture');await transfers.enqueue(tx,vo,o.payment)})}
const postCount=()=>requests.filter(r=>r.method==='POST'&&r.url.pathname==='/v1/transfers').length
beforeEach(()=>{
  store.reset();fixtures();config.paymentSafetyEnabled=true;config.stripeSecretKey='sk_test_unit_fixture';config.stripeWebhookSecret='whsec_unit_fixture';config.stripeConnectWebhookSecret='';config.stripeTestCredentialDigest=stripeTestCredentialDigest(config)
  rawCalls.length=0;providerTransfers.length=0;providerRefunds.length=0;requests.length=0;fakeFetch.mockClear();notify.mockClear();transport=defaultTransport
  accountState=v2Account('active')
  transfers=createSellerTransferService(store,stripe,()=>store.clock)
  webhook=createStripeWebhookProcessor(store,verifyStripeSignature,notify,()=>store.clock,stripe)
})

describe('signature and activation boundaries',()=>{
  test('valid raw signatures and rotated v1 signatures verify',async()=>{
    const raw=JSON.stringify(event());const sig=await signature(raw)
    expect(await verifyStripeSignature(raw,sig)).toBe(true)
    expect(await verifyStripeSignature(raw,sig.replace('v1=',`v1=${'0'.repeat(64)},v1=`))).toBe(true)
    expect(await verifyStripeSignature(raw+' ',sig)).toBe(false)
  })
  test.each(['NaN','Infinity','1e999','-1','1.5','',String(Math.floor(Date.now()/1000)-1000)])('invalid/stale timestamp %s is rejected',async t=>{
    const raw=JSON.stringify(event());expect(await verifyStripeSignature(raw,await signature(raw,t))).toBe(false)
  })
  test('multiple timestamp fields and malformed signatures are rejected',async()=>{
    const raw=JSON.stringify(event());const sig=await signature(raw)
    expect(await verifyStripeSignature(raw,sig+',t=1')).toBe(false)
    expect(await verifyStripeSignature(raw,'t=123,v1=zz')).toBe(false)
    expect(await verifyStripeSignature(raw,null)).toBe(false)
  })
  test('signature rejection precedes all persistence',async()=>{
    await expect(webhook(JSON.stringify(event()),'t=0,v1=bad')).rejects.toMatchObject({status:400,code:'BAD_SIGNATURE'})
    expect(store.transactions).toBe(0);expect(requests).toEqual([])
  })
  test('activation is disabled before database access',async()=>{
    config.paymentSafetyEnabled=false
    await expect(deliver(event())).rejects.toMatchObject({status:503,code:'PAYMENT_SAFETY_DISABLED'})
    await expect(transfers.process('vo-fixture')).rejects.toMatchObject({status:503})
    expect(store.transactions).toBe(0);expect(requests).toEqual([])
  })
})

describe('durable webhook receipts and business transitions',()=>{
  test('success commits payment and receipt before a single notification',async()=>{
    const result=await deliver(event())
    expect(result).toEqual({received:true});expect(store.data.orders.get('order-fixture').payment.status).toBe('paid')
    expect(store.data.receipts.size).toBe(1);expect(notify).toHaveBeenCalledTimes(1);expect(store.inTransaction()).toBe(false)
  })
  test('concurrent copies of one event apply business effects once',async()=>{
    await Promise.all(Array.from({length:12},()=>deliver(event())))
    expect(store.data.receipts.size).toBe(1);expect(store.data.audits).toHaveLength(1);expect(notify).toHaveBeenCalledTimes(1)
  })
  test('distinct success event IDs do not repeat paid effects',async()=>{
    await Promise.all(Array.from({length:8},(_,i)=>deliver(event('payment_intent.succeeded','evt_success_'+i))))
    expect(store.data.receipts.size).toBe(8);expect(store.data.audits).toHaveLength(1);expect(notify).toHaveBeenCalledTimes(1)
  })
  test('deduplication survives a fresh processor instance',async()=>{
    await deliver(event());const restarted=createStripeWebhookProcessor(store,verifyStripeSignature,notify,()=>store.clock,stripe)
    await deliver(event(),restarted);expect(notify).toHaveBeenCalledTimes(1);expect(store.data.audits).toHaveLength(1)
  })
  test('whitespace/key-order changes retain the same canonical event hash',async()=>{
    const e=event();await deliver(e)
    const raw=JSON.stringify({data:e.data,livemode:e.livemode,type:e.type,id:e.id},null,2)
    await webhook(raw,await signature(raw));expect(notify).toHaveBeenCalledTimes(1)
  })
  test('conflicting content for a committed event ID is rejected',async()=>{
    await deliver(event());const changed=event();changed.data.object.amount=1
    await expect(deliver(changed)).rejects.toMatchObject({code:'STRIPE_EVENT_CONFLICT'})
    expect(store.data.receipts.size).toBe(1);expect(notify).toHaveBeenCalledTimes(1)
  })
  test('audit failure rolls back payment and receipt; delivery can retry',async()=>{
    store.failAudit=true
    await expect(deliver(event())).rejects.toThrow('Injected audit failure')
    expect(store.data.receipts.size).toBe(0);expect(store.data.orders.get('order-fixture').payment.status).toBe('requires_payment');expect(notify).not.toHaveBeenCalled()
    await deliver(event());expect(notify).toHaveBeenCalledTimes(1)
  })
  test.each(['amount','currency','intent','mode','account'])('mismatched %s event cannot pay an order',async field=>{
    const e:any=event()
    if(field==='amount')e.data.object.amount=1
    if(field==='currency')e.data.object.currency='eur'
    if(field==='intent')e.data.object.id='pi_another'
    if(field==='mode')e.livemode=true
    if(field==='account')e.account='acct_another'
    await expect(deliver(e)).rejects.toBeDefined()
    expect(store.data.receipts.size).toBe(0);expect(store.data.orders.get('order-fixture').payment.status).toBe('requires_payment');expect(store.data.stock.get('product-fixture')).toBe(4)
  })
  test('an unlinked intent that does not match the order exactly stays retriable, never acknowledged',async()=>{
    delete store.data.orders.get('order-fixture').payment.intentId
    const wrongAmount=event();wrongAmount.data.object.amount=999;wrongAmount.data.object.amount_received=999
    await expect(deliver(wrongAmount)).rejects.toMatchObject({status:503,code:'PAYMENT_NOT_LINKED'})
    const wrongCurrency=event('payment_intent.succeeded','evt_currency');wrongCurrency.data.object.currency='eur'
    await expect(deliver(wrongCurrency)).rejects.toMatchObject({status:503,code:'PAYMENT_NOT_LINKED'})
    const unknownOrder=event('payment_intent.succeeded','evt_unknown');unknownOrder.data.object.metadata.order_id='order-missing'
    await expect(deliver(unknownOrder)).rejects.toMatchObject({status:503,code:'PAYMENT_NOT_LINKED'})
    expect(store.data.receipts.size).toBe(0);expect(store.data.orders.get('order-fixture').payment.intentId).toBeUndefined()
  })
  test('a lost checkout link is restored from the exact signed event and paid once',async()=>{
    delete store.data.orders.get('order-fixture').payment.intentId
    await Promise.all([deliver(event()),deliver(event())])
    const p=store.data.orders.get('order-fixture').payment
    expect(p.intentId).toBe('pi_fixture');expect(p.status).toBe('paid');expect(store.data.receipts.size).toBe(1);expect(notify).toHaveBeenCalledTimes(1)
    expect(store.data.audits.filter(a=>a.includes('payment intent linked from a signed event'))).toHaveLength(1)
  })
  test('a lost link with an already-released reservation is linked and quarantined, never fulfilled',async()=>{
    const p=store.data.orders.get('order-fixture').payment;delete p.intentId;p.status='failed';p.stockReleasedAt='2026-11-01T00:00:00.000Z'
    await deliver(event())
    const after=store.data.orders.get('order-fixture').payment
    expect(after.intentId).toBe('pi_fixture');expect(after.reconciliationRequired).toBe(true);expect(after.status).toBe('failed');expect(notify).not.toHaveBeenCalled()
  })
  test('a lost link with a terminal cancellation links and releases stock once',async()=>{
    delete store.data.orders.get('order-fixture').payment.intentId
    await deliver(event('payment_intent.canceled','evt_cancel_unlinked'));await deliver(event('payment_intent.canceled','evt_cancel_unlinked_2'))
    expect(store.data.orders.get('order-fixture').payment).toMatchObject({intentId:'pi_fixture',status:'failed'})
    expect(store.data.stock.get('product-fixture')).toBe(5);expect(store.data.vendors.get('vo-fixture').status).toBe('cancelled')
  })
  test('failed attempts do not release inventory before later success',async()=>{
    await deliver(event('payment_intent.payment_failed','evt_failed'));expect(store.data.stock.get('product-fixture')).toBe(4)
    expect(store.data.vendors.get('vo-fixture').status).toBe('awaiting_shipment')
    await deliver(event());await deliver(event('payment_intent.payment_failed','evt_failed_late'))
    expect(store.data.orders.get('order-fixture').payment.status).toBe('paid');expect(store.data.stock.get('product-fixture')).toBe(4)
  })
  test('terminal cancellation releases stock once across repeated/different event IDs',async()=>{
    await Promise.all([deliver(event('payment_intent.canceled','evt_c1')),deliver(event('payment_intent.canceled','evt_c1')),deliver(event('payment_intent.canceled','evt_c2'))])
    expect(store.data.stock.get('product-fixture')).toBe(5);expect(store.data.vendors.get('vo-fixture').history).toHaveLength(1)
    expect(store.data.orders.get('order-fixture').payment.status).toBe('failed')
  })
  test('late success after cancellation is quarantined without reactivating fulfillment',async()=>{
    await deliver(event('payment_intent.canceled','evt_canceled'));await deliver(event())
    const p=store.data.orders.get('order-fixture').payment
    expect(p.status).toBe('failed');expect(p.reconciliationRequired).toBe(true)
    expect(store.data.stock.get('product-fixture')).toBe(5);expect(store.data.vendors.get('vo-fixture').status).toBe('cancelled');expect(notify).not.toHaveBeenCalled()
  })
  test('cancellation after confirmed success cannot restore paid stock',async()=>{
    await deliver(event());await deliver(event('payment_intent.canceled','evt_stale_cancel'))
    expect(store.data.orders.get('order-fixture').payment.status).toBe('paid');expect(store.data.stock.get('product-fixture')).toBe(4)
  })
  test('legacy failed orders and unsafe fulfillment states require reconciliation',async()=>{
    store.data.orders.get('order-fixture').payment.status='failed';await deliver(event())
    expect(store.data.orders.get('order-fixture').payment.reconciliationRequired).toBe(true)
    store.reset();fixtures();store.data.vendors.get('vo-fixture').status='shipped'
    await deliver(event('payment_intent.canceled','evt_unsafe_cancel'))
    expect(store.data.orders.get('order-fixture').payment.reconciliationRequired).toBe(true);expect(store.data.stock.get('product-fixture')).toBe(4)
  })
  test('notification failure cannot roll back committed payment or duplicate it on replay',async()=>{
    notify.mockRejectedValueOnce(new Error('Fixture notification unavailable'))
    await deliver(event());await deliver(event());expect(store.data.receipts.size).toBe(1);expect(notify).toHaveBeenCalledTimes(1)
  })
  test('unsupported signed events are durably ignored',async()=>{
    const e:any=event('customer.updated','evt_other');e.data.object.id='cus_fixture'
    await deliver(e);expect(store.data.receipts.get('evt_other')?.outcome).toBe('ignored');expect(store.data.audits).toEqual([])
  })
  test('HTTP webhook route preserves its success envelope/status',async()=>{
    const raw=JSON.stringify(event('payment_intent.payment_failed','evt_http'))
    const res=await handle(new Request('http://test/api/webhooks/stripe',{method:'POST',headers:{'Content-Type':'application/json','Stripe-Signature':await signature(raw)},body:raw}))
    expect(res.status).toBe(201);expect(await res.json()).toEqual({data:{received:true}})
  })
  test('an account read without the recipient configuration is not taken as a status',async()=>{
    accountState={id:'acct_fixture',object:'v2.core.account',applied_configurations:['recipient'],metadata:{}}
    const e={id:'evt_account_noinclude',type:'account.updated',livemode:false,account:'acct_fixture',data:{object:{id:'acct_fixture'}}}
    await expect(deliver(e)).rejects.toMatchObject({status:502,code:'INVALID_PROVIDER_RESPONSE'});expect(store.data.accounts.get('shop-fixture').status).toBe('active')
  })
  test('account events verify current state rather than trusting stale activation snapshots',async()=>{
    accountState=v2Account('restricted','restricted')
    const e={id:'evt_account',type:'account.updated',livemode:false,account:'acct_fixture',data:{object:{id:'acct_fixture',payouts_enabled:true,capabilities:{transfers:'active'}}}}
    await deliver(e);expect(store.data.accounts.get('shop-fixture').status).toBe('onboarding')
    expect(requests[0]?.method).toBe('GET');await deliver(e);expect(requests).toHaveLength(1)
  })
})

describe('Connected accounts webhook endpoint (STRIPE_CONNECT_WEBHOOK_SECRET)',()=>{
  const CONNECT='whsec_connect_unit_fixture'
  const viaConnect=async(e:any)=>{const raw=JSON.stringify(e);const p=createStripeWebhookProcessor(store,verifyStripeWebhook,notify,()=>store.clock,stripe);return p(raw,await signature(raw,undefined,CONNECT))}
  const account=(id='evt_connect_account')=>({id,type:'account.updated',livemode:false,account:'acct_fixture',data:{object:{id:'acct_fixture',payouts_enabled:true,capabilities:{transfers:'active'}}}})
  beforeEach(()=>{store.data.accounts.get('shop-fixture').status='onboarding'})
  test('the endpoint that signed a delivery is told apart; the Connect secret is refused while unset',async()=>{
    const raw=JSON.stringify(account())
    expect(await verifyStripeWebhook(raw,await signature(raw))).toBe('platform')
    expect(await verifyStripeWebhook(raw,await signature(raw,undefined,CONNECT))).toBeNull()
    await expect(viaConnect(account())).rejects.toMatchObject({status:400,code:'BAD_SIGNATURE'})
    expect(store.data.accounts.get('shop-fixture').status).toBe('onboarding')
    config.stripeConnectWebhookSecret=CONNECT
    expect(await verifyStripeWebhook(raw,await signature(raw,undefined,CONNECT))).toBe('connect')
    expect(await verifyStripeWebhook(raw,await signature(raw,undefined,'whsec_other'))).toBeNull()
  })
  test('a seller account.updated from the Connect endpoint activates payouts after re-reading the account',async()=>{
    config.stripeConnectWebhookSecret=CONNECT
    expect(await viaConnect(account())).toEqual({received:true})
    expect(store.data.accounts.get('shop-fixture').status).toBe('active')
    expect(requests.map(r=>`${r.method} ${r.url.pathname}${r.url.search}`)).toEqual(['GET /v2/core/accounts/acct_fixture?include%5B0%5D=configuration.recipient&include%5B1%5D=requirements'])
  })
  test('the Connect endpoint cannot mark orders paid or carry platform events',async()=>{
    config.stripeConnectWebhookSecret=CONNECT
    const paid={...event('payment_intent.succeeded','evt_connect_paid'),account:'acct_fixture'}
    expect(await viaConnect(paid)).toEqual({received:true})
    expect(store.data.receipts.get('evt_connect_paid')?.outcome).toBe('ignored')
    expect(store.data.orders.get('order-fixture').payment.status).toBe('requires_payment')
    expect(notify).not.toHaveBeenCalled()
    await expect(viaConnect({...event('payment_intent.succeeded','evt_connect_noacct')})).rejects.toMatchObject({status:400,code:'STRIPE_ACCOUNT_MISMATCH'})
    expect(requests).toHaveLength(0)
  })
})


describe('persistent seller transfer operations',()=>{
  test('one frozen operation yields one provider transfer and durable receipt',async()=>{
    fixtures('paid');await queue();const op=structuredClone(store.data.operations.get('vo-fixture')!)
    expect(op.state).toBe('pending');expect(op.idempotency_key.startsWith('vb-transfer-test-')).toBe(true)
    expect(await transfers.process('vo-fixture')).toMatchObject({action:'succeeded'})
    const saved=store.data.operations.get('vo-fixture')!
    expect(saved.state).toBe('succeeded');expect(saved.stripe_transfer_id).toBe('tr_fixture_1');expect(saved.completed_at).not.toBeNull()
    expect((requests[0]!.init.headers as any)['Idempotency-Key']).toBe(op.idempotency_key)
    expect(providerTransfers[0].amount).toBe(op.amount_cents);expect(providerTransfers[0].metadata.operation_key).toBe(op.idempotency_key)
    await queue();await transfers.process('vo-fixture');expect(postCount()).toBe(1);expect(store.data.operations.size).toBe(1)
  })
  test('shipping labels (0022) come off the transfer amount; a payout fully used by labels queues no transfer',async()=>{
    fixtures('paid');store.data.vendors.get('vo-fixture').label_cost_cents=545
    await queue();expect(store.data.operations.get('vo-fixture')!.amount_cents).toBe(1050-545)
    expect(await transfers.process('vo-fixture')).toMatchObject({action:'succeeded'});expect(providerTransfers[0].amount).toBe(505)
    store.reset();fixtures('paid');store.data.vendors.get('vo-fixture').label_cost_cents=1050
    await queue();expect(store.data.operations.size).toBe(0);expect(postCount()).toBe(1)
  })
  test('a label cost that changed after queueing blocks the send for review',async()=>{
    fixtures('paid');await queue();store.data.vendors.get('vo-fixture').label_cost_cents=100
    expect(await transfers.process('vo-fixture')).toMatchObject({action:'none'})
    expect(store.data.operations.get('vo-fixture')!).toMatchObject({state:'needs_reconciliation',last_error_code:'ELIGIBILITY_CHANGED'});expect(postCount()).toBe(0)
  })
  test('concurrent completions and recovery workers cannot create duplicate transfers',async()=>{
    fixtures('paid');await Promise.all(Array.from({length:8},()=>queue()))
    await Promise.all(Array.from({length:10},()=>transfers.process('vo-fixture')))
    expect(store.data.operations.size).toBe(1);expect(postCount()).toBe(1);expect(store.data.operations.get('vo-fixture')!.state).toBe('succeeded')
  })
  test('operation insertion and fulfillment transition roll back together',async()=>{
    fixtures('paid');store.data.vendors.get('vo-fixture').status='shipped';store.failAudit=true
    await expect(store.transaction(async tx=>{
      const o=await tx.lockOrder('order-fixture');const vo=await tx.lockVendorOrder('vo-fixture')
      vo.status='delivered';store.data.vendors.set(vo.id,vo);await transfers.enqueue(tx,vo,o.payment)
    })).rejects.toThrow('Injected audit failure')
    expect(store.data.vendors.get('vo-fixture').status).toBe('shipped');expect(store.data.operations.size).toBe(0);expect(postCount()).toBe(0)
  })
  test('a crash before claim commit permits a first send, with no prior provider call',async()=>{
    fixtures('paid');await queue();store.failSave=op=>op.state==='in_flight'
    await expect(transfers.process('vo-fixture')).rejects.toThrow('Injected persistence failure')
    expect(postCount()).toBe(0);expect(store.data.operations.get('vo-fixture')!.attempt_count).toBe(0)
    store.failSave=null;await transfers.process('vo-fixture');expect(postCount()).toBe(1)
  })
  test('timeout after provider acceptance recovers by GET, never a second POST',async()=>{
    fixtures('paid');await queue();const key=store.data.operations.get('vo-fixture')!.idempotency_key
    transport=async(url,init)=>{
      if(init.method==='POST'&&url.pathname==='/v1/transfers'){providerTransfers.push(transferFromBody(init));throw new Error('Fixture lost response')}
      return defaultTransport(url,init)
    }
    await expect(transfers.process('vo-fixture')).rejects.toMatchObject({status:502,code:'TRANSFER_REQUIRES_RECONCILIATION'})
    expect(store.data.operations.get('vo-fixture')!.state).toBe('needs_reconciliation')
    transfers=createSellerTransferService(store,stripe,()=>store.clock)
    expect(await transfers.process('vo-fixture')).toMatchObject({action:'succeeded'})
    expect(postCount()).toBe(1);expect(store.data.operations.get('vo-fixture')!.idempotency_key).toBe(key)
    expect(requests.at(-1)!.url.searchParams.get('transfer_group')).toBe('order-fixture')
  })
  test('unconfirmed timeout stays in reconciliation even beyond provider key retention',async()=>{
    fixtures('paid');await queue();transport=async(url,init)=>{
      if(init.method==='POST'&&url.pathname==='/v1/transfers')throw new Error('Fixture connection lost')
      return defaultTransport(url,init)
    }
    await expect(transfers.process('vo-fixture')).rejects.toMatchObject({status:502})
    store.clock+=7*24*3600*1000
    const restarted=createSellerTransferService(store,stripe,()=>store.clock)
    for(let i=0;i<3;i++)expect(await restarted.process('vo-fixture')).toMatchObject({action:'needs_reconciliation'})
    expect(postCount()).toBe(1);expect(store.data.operations.get('vo-fixture')!.state).toBe('needs_reconciliation')
  })
  test('a database outage after Stripe success leaves a recoverable lease',async()=>{
    fixtures('paid');await queue();let failures=2
    store.failSave=op=>op.state!=='in_flight'&&failures-->0
    await expect(transfers.process('vo-fixture')).rejects.toMatchObject({status:502})
    expect(store.data.operations.get('vo-fixture')!.state).toBe('in_flight')
    expect(await transfers.process('vo-fixture')).toMatchObject({action:'none'});expect(postCount()).toBe(1)
    store.clock+=121_000;store.failSave=null
    expect(await transfers.process('vo-fixture')).toMatchObject({action:'succeeded'});expect(postCount()).toBe(1)
  })
  test('stale workers cannot overwrite a newer lease or receipt',async()=>{
    fixtures('paid');await queue();let release!:()=>void;let entered!:()=>void
    const started=new Promise<void>(r=>{entered=r}), gate=new Promise<void>(r=>{release=r})
    transport=async(url,init)=>{
      if(init.method==='POST'&&url.pathname==='/v1/transfers'){
        const accepted=transferFromBody(init);providerTransfers.push(accepted);entered();await gate;return response(accepted)
      }
      return defaultTransport(url,init)
    }
    const old=transfers.process('vo-fixture');await started;store.clock+=121_000
    expect(await transfers.process('vo-fixture')).toMatchObject({action:'succeeded'})
    const receipt=structuredClone(store.data.operations.get('vo-fixture'))
    release();await expect(old).rejects.toMatchObject({status:502})
    expect(store.data.operations.get('vo-fixture')).toEqual(receipt);expect(postCount()).toBe(1)
  })
  test('definitive provider rejection is recorded without automatic retry',async()=>{
    fixtures('paid');await queue();transport=async()=>response({error:{code:'account_invalid',message:'fixture'}},400)
    await expect(transfers.process('vo-fixture')).rejects.toMatchObject({status:502})
    expect(store.data.operations.get('vo-fixture')!.state).toBe('failed')
    await transfers.process('vo-fixture');expect(postCount()).toBe(1)
  })
  test.each(['amount','destination','source','refund','payment','review'])('changed %s eligibility blocks the first send',async field=>{
    fixtures('paid');await queue();const o=store.data.orders.get('order-fixture'),vo=store.data.vendors.get('vo-fixture')
    if(field==='amount')vo.payout_cents=1
    if(field==='destination')store.data.accounts.get('shop-fixture').stripe_account_id='acct_changed'
    if(field==='source')o.payment.chargeId='ch_changed'
    if(field==='refund')store.data.refunds.set('vo-fixture',100)
    if(field==='payment')o.payment.status='failed'
    if(field==='review')o.payment.refundReconciliationRequired=true
    await transfers.process('vo-fixture');expect(postCount()).toBe(0)
    expect(store.data.operations.get('vo-fixture')!.state).toBe('needs_reconciliation')
  })
  test('incomplete Connect onboarding preserves pending work for explicit recovery',async()=>{
    fixtures('paid');store.data.accounts.get('shop-fixture').status='onboarding';await queue()
    await transfers.process('vo-fixture');expect(postCount()).toBe(0);expect(store.data.operations.get('vo-fixture')!.state).toBe('pending')
    store.data.accounts.get('shop-fixture').status='active'
    expect(await transfers.recover(10)).toEqual([{vendorOrderId:'vo-fixture',action:'succeeded'}]);expect(postCount()).toBe(1)
  })
  test.each(['pending','rejected','suspended'])('a %s shop cannot queue a transfer',async status=>{
    fixtures('paid');store.data.accounts.get('shop-fixture').shop_status=status
    await expect(queue()).rejects.toMatchObject({status:403,code:'SHOP_NOT_ACTIVE'})
    expect(store.data.operations.size).toBe(0);expect(postCount()).toBe(0)
  })
  test('a shop suspended after queueing holds its transfer until reinstated',async()=>{
    fixtures('paid');await queue();store.data.accounts.get('shop-fixture').shop_status='suspended'
    expect(await transfers.process('vo-fixture')).toMatchObject({action:'none'});expect(postCount()).toBe(0)
    expect(store.data.operations.get('vo-fixture')).toMatchObject({state:'pending',last_error_code:'SHOP_NOT_ACTIVE'})
    expect(await transfers.recover(10)).toEqual([{vendorOrderId:'vo-fixture',action:'none'}]);expect(postCount()).toBe(0)
    store.data.accounts.get('shop-fixture').shop_status='approved'
    expect(await transfers.recover(10)).toEqual([{vendorOrderId:'vo-fixture',action:'succeeded'}]);expect(postCount()).toBe(1)
  })
  test('a new-seller payout hold keeps the transfer pending with its frozen amount, then sends it once the hold ends',async()=>{
    fixtures('paid');await queue()
    const frozen=structuredClone(store.data.operations.get('vo-fixture')!)
    store.holds.set('shop-fixture',new Date(store.clock+3*86_400_000).toISOString())
    expect(await transfers.process('vo-fixture')).toMatchObject({action:'none'});expect(postCount()).toBe(0)
    expect(store.data.operations.get('vo-fixture')).toMatchObject({state:'pending',attempt_count:0,last_error_code:'PAYOUT_HOLD',amount_cents:frozen.amount_cents,idempotency_key:frozen.idempotency_key,destination_account_id:frozen.destination_account_id})
    store.clock+=3*86_400_000-1
    expect(await transfers.recover(10)).toEqual([{vendorOrderId:'vo-fixture',action:'none'}]);expect(postCount()).toBe(0)
    store.clock+=1
    expect(await transfers.recover(10)).toEqual([{vendorOrderId:'vo-fixture',action:'succeeded'}]);expect(postCount()).toBe(1)
    expect(providerTransfers[0]).toMatchObject({amount:frozen.amount_cents,destination:frozen.destination_account_id,metadata:{operation_key:frozen.idempotency_key}})
  })
  test('switching the hold off releases a held transfer on the next recovery run',async()=>{
    fixtures('paid');await queue();store.holds.set('shop-fixture',new Date(store.clock+86_400_000).toISOString())
    await transfers.process('vo-fixture');expect(postCount()).toBe(0)
    store.holds.delete('shop-fixture')
    expect(await transfers.recover(10)).toEqual([{vendorOrderId:'vo-fixture',action:'succeeded'}]);expect(postCount()).toBe(1)
  })
  test('the hold never touches a transfer already in flight: reconciliation still runs',async()=>{
    fixtures('paid');await queue()
    const op=store.data.operations.get('vo-fixture')!;op.state='in_flight';op.attempt_count=1;op.lease_expires_at=new Date(store.clock-1).toISOString()
    store.holds.set('shop-fixture',new Date(store.clock+86_400_000).toISOString())
    await transfers.recover(10)
    expect(store.data.operations.get('vo-fixture')!.last_error_code).not.toBe('PAYOUT_HOLD')
  })
  test('an open or lost chargeback holds the shop\'s transfer with its frozen amount until staff resolve it',async()=>{
    fixtures('paid');await queue()
    const frozen=structuredClone(store.data.operations.get('vo-fixture')!)
    store.disputed.add('shop-fixture')
    expect(await transfers.process('vo-fixture')).toMatchObject({action:'none'});expect(postCount()).toBe(0)
    expect(store.data.operations.get('vo-fixture')).toMatchObject({state:'pending',attempt_count:0,last_error_code:'DISPUTE_HOLD',amount_cents:frozen.amount_cents,idempotency_key:frozen.idempotency_key})
    expect(await transfers.recover(10)).toEqual([{vendorOrderId:'vo-fixture',action:'none'}]);expect(postCount()).toBe(0)
    store.disputed.delete('shop-fixture')
    expect(await transfers.recover(10)).toEqual([{vendorOrderId:'vo-fixture',action:'succeeded'}]);expect(postCount()).toBe(1)
  })
  test('legacy completed orders without an operation are never automatically paid',async()=>{
    fixtures('paid');expect(await transfers.process('vo-fixture')).toMatchObject({action:'none'})
    expect(store.data.operations.size).toBe(0);expect(postCount()).toBe(0)
  })
  test('three vendors retain independent immutable keys and the shared source charge',async()=>{
    fixtures('paid');store.data.orders.get('order-fixture').total_cents=3480
    for(let i=1;i<=2;i++){
      store.data.accounts.set('shop-'+i,{shop_id:'shop-'+i,status:'active',stripe_account_id:'acct_fixture_'+i,shop_status:'approved'})
      store.data.vendors.set('vo-'+i,{...structuredClone(store.data.vendors.get('vo-fixture')),id:'vo-'+i,shop_id:'shop-'+i})
    }
    await store.transaction(async tx=>{
      const o=await tx.lockOrder('order-fixture')
      for(const vo of await tx.vendorOrders(o.id))await transfers.enqueue(tx,vo,o.payment)
    })
    await Promise.all([...store.data.operations.keys()].map(id=>transfers.process(id)))
    expect(postCount()).toBe(3);expect(new Set(providerTransfers.map(t=>t.metadata.operation_key)).size).toBe(3)
    expect(providerTransfers.every(t=>t.source_transaction==='ch_fixture')).toBe(true)
    expect(providerTransfers.reduce((sum,t)=>sum+t.amount,0)).toBe(3150)
  })
  test('a Stripe mode change cannot send a test operation using another environment',async()=>{
    fixtures('paid');await queue();config.stripeSecretKey='sk_live_deliberately_not_a_real_key'
    await expect(transfers.process('vo-fixture')).rejects.toMatchObject({status:503});expect(requests).toEqual([])
    expect(store.data.operations.get('vo-fixture')!.state).toBe('pending')
  })
  test('reversed, mismatched, or duplicate reconciliation records never confirm a payout',async()=>{
    fixtures('paid');await queue();transport=async()=>{throw new Error('Fixture timeout')}
    await expect(transfers.process('vo-fixture')).rejects.toMatchObject({status:502})
    const op=store.data.operations.get('vo-fixture')!
    const t={id:'tr_fixture_existing',object:'transfer',amount:op.amount_cents,currency:'usd',destination:op.destination_account_id,source_transaction:op.source_charge_id,
      transfer_group:'order-fixture',livemode:false,reversed:false,amount_reversed:0,metadata:{vendor_order_id:op.vendor_order_id,operation_key:op.idempotency_key}}
    transport=async()=>response({data:[{...t,reversed:true}],has_more:false})
    await expect(transfers.process('vo-fixture')).rejects.toMatchObject({status:502})
    transport=async()=>response({data:[t,{...t,id:'tr_second'}],has_more:false})
    expect(await transfers.process('vo-fixture')).toMatchObject({action:'needs_reconciliation'})
    expect(postCount()).toBe(1)
  })
  test('bounded pagination cannot interpret an incomplete scan as proof of no transfer',async()=>{
    fixtures('paid');await queue();transport=async()=>{throw new Error('Fixture timeout')}
    await expect(transfers.process('vo-fixture')).rejects.toMatchObject({status:502})
    let page=0;transport=async()=>response({data:[{id:'tr_page_'+(++page),metadata:{}}],has_more:true})
    await expect(transfers.process('vo-fixture')).rejects.toMatchObject({status:502})
    expect(page).toBe(4);expect(postCount()).toBe(1);expect(store.data.operations.get('vo-fixture')!.state).toBe('needs_reconciliation')
  })
  test('recovery validates its batch size before querying work',async()=>{
    for(const limit of [0,101,1.5])await expect(transfers.recover(limit)).rejects.toThrow('Recovery limit')
    expect(requests).toEqual([])
  })
})

describe('refund and transfer coordination',()=>{
  test('existing transfer operations block an uncoordinated refund',async()=>{
    fixtures('paid');await queue()
    await expect(refundVendorOrder(store.data.vendors.get('vo-fixture'),100,'fixture','tester')).rejects.toMatchObject({status:409,code:'REFUND_REQUIRES_RECONCILIATION'})
    expect(requests).toEqual([]);expect(store.data.refunds.size).toBe(0)
  })
  test('a successful prior refund blocks subsequent full-amount transfer creation',async()=>{
    fixtures('paid');await refundVendorOrder(store.data.vendors.get('vo-fixture'),100,'fixture','tester')
    expect(store.data.refunds.get('vo-fixture')).toBe(100)
    await expect(queue()).rejects.toMatchObject({status:409,code:'TRANSFER_REQUIRES_RECONCILIATION'})
    expect(postCount()).toBe(0)
  })
  test('uncertain refund response commits a blocking marker before returning an error',async()=>{
    fixtures('paid');transport=async()=>{throw new Error('Fixture refund timeout')}
    await expect(refundVendorOrder(store.data.vendors.get('vo-fixture'),100,'fixture','tester')).rejects.toMatchObject({status:502,code:'REFUND_REQUIRES_RECONCILIATION'})
    expect(store.data.orders.get('order-fixture').payment.refundReconciliationRequired).toBe(true)
    await expect(queue()).rejects.toMatchObject({status:409})
    await expect(refundVendorOrder(store.data.vendors.get('vo-fixture'),100,'fixture','tester')).rejects.toMatchObject({status:409})
    expect(requests).toHaveLength(1)
  })
})

describe('Stripe transport behavior',()=>{
  test('GET query parameters are encoded and never carry an idempotency header',async()=>{
    await stripe('/transfers',{destination:'acct_fixture',transfer_group:'order & one',limit:100},'GET',{idempotencyKey:'ignored-on-get'})
    expect(requests[0]!.url.searchParams.get('transfer_group')).toBe('order & one')
    expect((requests[0]!.init.headers as any)['Idempotency-Key']).toBeUndefined();expect(requests[0]!.init.body).toBeUndefined()
  })
  test.each([400,409,429,500])('HTTP %s response gets conservative uncertainty classification',async status=>{
    transport=async()=>response({error:{code:'fixture_error',message:'do-not-expose-provider-text'}},status)
    try{await stripe('/transfers',{},'POST',{idempotencyKey:'fixture-key'});throw new Error('Expected rejection')}
    catch(e:any){expect(e).toBeInstanceOf(StripeRequestError);expect(e.uncertain).toBe(status!==400);expect(e.message).not.toContain('do-not-expose-provider-text')}
    expect(requests).toHaveLength(1)
  })
  test('timeout aborts the request and does not automatically retry',async()=>{
    transport=async(_url,init)=>new Promise((_resolve,reject)=>{
      init.signal!.addEventListener('abort',()=>reject(new Error('Fixture abort')),{once:true})
    })
    await expect(stripe('/transfers',{},'POST',{idempotencyKey:'fixture-timeout',timeoutMs:2})).rejects.toMatchObject({uncertain:true,safeCode:'PROVIDER_TIMEOUT'})
    expect(requests).toHaveLength(1)
  })
})


describe('additional failure boundaries',()=>{
  test('account lookup failure rolls back its receipt and cached state',async()=>{
    const e={id:'evt_account_retry',type:'account.updated',livemode:false,data:{object:{id:'acct_fixture'}}}
    transport=async()=>{throw new Error('Fixture account read timeout')}
    await expect(deliver(e)).rejects.toMatchObject({status:502})
    expect(store.data.receipts.size).toBe(0);expect(store.data.accounts.get('shop-fixture').status).toBe('active')
    transport=defaultTransport;await deliver(e);expect(store.data.receipts.size).toBe(1)
  })
  test('refund winning the transaction race prevents transfer creation',async()=>{
    fixtures('paid')
    const results=await Promise.allSettled([refundVendorOrder(store.data.vendors.get('vo-fixture'),100,'fixture','tester'),queue()])
    expect(results[0].status).toBe('fulfilled');expect(results[1].status).toBe('rejected')
    expect(store.data.refunds.get('vo-fixture')).toBe(100);expect(store.data.operations.size).toBe(0);expect(postCount()).toBe(0)
  })
  test('transfer queue winning the transaction race blocks the refund',async()=>{
    fixtures('paid')
    const results=await Promise.allSettled([queue(),refundVendorOrder(store.data.vendors.get('vo-fixture'),100,'fixture','tester')])
    expect(results[0].status).toBe('fulfilled');expect(results[1].status).toBe('rejected')
    expect(store.data.operations.size).toBe(1);expect(store.data.refunds.size).toBe(0);expect(requests).toEqual([])
  })
  test('a pending refund is held for reconciliation rather than reported as completed',async()=>{
    fixtures('paid');transport=async()=>response({id:'re_pending_fixture',status:'pending'})
    await expect(refundVendorOrder(store.data.vendors.get('vo-fixture'),100,'fixture','tester')).rejects.toMatchObject({code:'REFUND_REQUIRES_RECONCILIATION'})
    expect(store.data.orders.get('order-fixture').payment.refundReconciliationRequired).toBe(true)
    expect(store.data.refunds.size).toBe(0);await expect(queue()).rejects.toBeDefined()
  })
  test('a malformed provider body cannot be treated as a confirmed transfer',async()=>{
    fixtures('paid');await queue();transport=async()=>new Response('not-json',{status:200})
    await expect(transfers.process('vo-fixture')).rejects.toMatchObject({status:502})
    expect(store.data.operations.get('vo-fixture')!.state).toBe('needs_reconciliation');expect(postCount()).toBe(1)
  })
})


describe('shared inventory transaction boundaries',()=>{
  test('checkout and restoration lock product IDs in a deterministic order',async()=>{
    const {adjustStock}=await import('../src/lib/inventory')
    const locked:string[]=[];const values=new Map([['product-a',2],['product-b',3]])
    const tx:any=async(strings:TemplateStringsArray,...args:any[])=>{
      const text=strings.join('?')
      if(text.includes('for update')){locked.push(args[0]);return[{id:args[0],stock:values.get(args[0]),variants:null}]}
      if(text.includes('update products set stock')){values.set(args[1],args[0]);return[]}
      throw new Error('Unexpected inventory fixture query')
    }
    const items=[{productId:'product-b',quantity:1},{productId:'product-a',quantity:1}]
    await adjustStock(tx,items,-1)
    expect(locked).toEqual(['product-a','product-b']);expect([...values.values()]).toEqual([1,2])
    locked.length=0;await adjustStock(tx,items,1)
    expect(locked).toEqual(['product-a','product-b']);expect([...values.values()]).toEqual([2,3])
    expect(items[0].productId).toBe('product-b')
  })
})

describe('refund operations (seller cancellation and admin refunds)',()=>{
  let refunds=createRefundService(store,stripe,()=>store.clock)
  const vo=()=>store.data.vendors.get('vo-fixture'),payment=()=>store.data.orders.get('order-fixture').payment
  const refundPosts=()=>requests.filter(r=>r.method==='POST'&&r.url.pathname==='/v1/refunds')
  const admin=(amountCents:number)=>refunds.refund({orderId:'order-fixture',vendorOrderId:'vo-fixture',kind:'admin',amountCents,reason:'Goodwill',actor:'support@example.test'})
  const cancel=()=>refunds.refund({orderId:'order-fixture',vendorOrderId:'vo-fixture',shopId:'shop-fixture',kind:'seller_cancel',reason:'Cancelled by seller',actor:'maker@example.test'})
  const unshipped=()=>{fixtures('paid');Object.assign(vo(),{status:'awaiting_shipment',history:[]})}
  const postFails=(fail:(init:RequestInit)=>Promise<Response>)=>{transport=async(url,init)=>url.pathname==='/v1/refunds'&&init.method==='POST'?fail(init):defaultTransport(url,init)}
  beforeEach(()=>{refunds=createRefundService(store,stripe,()=>store.clock);(config as any).allowUnpaidTestOrders=false})

  test('Stripe is called with no transaction open; the refund and its status are recorded together',async()=>{
    fixtures('paid')
    expect(await admin(160)).toMatchObject({outcome:'refunded',amountCents:160})
    expect(vo().status).toBe('delivered');expect(vo().history.at(-1).status).toBe('partially_refunded')
    expect(refundPosts()).toHaveLength(1);expect((refundPosts()[0].init.headers as any)['Idempotency-Key']).toStartWith('vb-refund-test-')
    expect(store.data.refundRows[0]).toMatchObject({amount_cents:160,provider_ref:'re_fixture_1'});expect(payment().pendingRefund).toBeUndefined()
    await admin(1000);expect(vo().status).toBe('refunded');expect(vo().history.at(-1).status).toBe('refunded')
  })
  test('concurrent refunds cannot exceed the refundable amount',async()=>{
    fixtures('paid')
    const results=await Promise.allSettled([admin(700),admin(700)])
    expect(results.map(r=>r.status).sort()).toEqual(['fulfilled','rejected'])
    expect((results.find(r=>r.status==='rejected') as any).reason).toMatchObject({status:409,code:'REFUND_IN_PROGRESS'})
    await expect(admin(700)).rejects.toMatchObject({status:409,code:'REFUND_CONFLICT'})
    expect(store.data.refunds.get('vo-fixture')).toBe(700);expect(refundPosts()).toHaveLength(1)
  })
  test('duplicate cancellations send one refund and restore stock once',async()=>{
    unshipped()
    const results=await Promise.allSettled([cancel(),cancel()])
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1)
    expect((results.find(r=>r.status==='rejected') as any).reason).toMatchObject({status:409,code:'REFUND_IN_PROGRESS'})
    expect(await cancel()).toMatchObject({outcome:'already_cancelled'})
    expect(vo().status).toBe('cancelled');expect(vo().history.filter((h:any)=>h.status==='cancelled')).toHaveLength(1)
    expect(store.data.stock.get('product-fixture')).toBe(5);expect(store.data.refunds.get('vo-fixture')).toBe(1160);expect(refundPosts()).toHaveLength(1)
  })
  test('a cancellation is rejected for orders that have already shipped',async()=>{
    fixtures('paid');Object.assign(vo(),{status:'shipped'})
    await expect(cancel()).rejects.toMatchObject({status:409,code:'INVALID_TRANSITION'});expect(requests).toEqual([])
  })
  test('a provider timeout leaves the order active, its stock reserved and the payment flagged',async()=>{
    unshipped();postFails(()=>Promise.reject(new Error('Fixture timeout')))
    await expect(cancel()).rejects.toMatchObject({status:502,code:'REFUND_REQUIRES_RECONCILIATION'})
    expect(vo().status).toBe('awaiting_shipment');expect(store.data.stock.get('product-fixture')).toBe(4);expect(store.data.refunds.size).toBe(0)
    expect(payment()).toMatchObject({refundReconciliationRequired:true,pendingRefund:{kind:'seller_cancel',amountCents:1160}})
    await expect(cancel()).rejects.toMatchObject({status:409});await expect(admin(10)).rejects.toMatchObject({status:409})
    expect(refundPosts()).toHaveLength(1)
  })
  test('recovery settles a timed-out cancellation from the Stripe record and never sends it again',async()=>{
    unshipped();postFails(()=>Promise.reject(new Error('Fixture timeout')))
    await expect(cancel()).rejects.toMatchObject({code:'REFUND_REQUIRES_RECONCILIATION'})
    expect(await refunds.recover(10)).toEqual([{orderId:'order-fixture',action:'needs_reconciliation'}])
    expect(vo().status).toBe('awaiting_shipment')
    // Stripe did receive the request before the timeout: its refund carries this order's key.
    providerRefunds.push({id:'re_fixture_late',object:'refund',status:'succeeded',amount:1160,payment_intent:'pi_fixture',metadata:{refund_key:payment().pendingRefund.key}})
    expect(await refunds.recover(10)).toEqual([{orderId:'order-fixture',action:'refunded'}])
    expect(vo().status).toBe('cancelled');expect(store.data.stock.get('product-fixture')).toBe(5)
    expect(store.data.refundRows).toMatchObject([{amount_cents:1160,provider_ref:'re_fixture_late'}])
    expect(payment().pendingRefund).toBeUndefined();expect(payment().refundReconciliationRequired).toBeUndefined()
    expect(refundPosts()).toHaveLength(1);expect(await refunds.recover(10)).toEqual([])
  })
  test('a definitive provider rejection releases the reservation and leaves the order unchanged',async()=>{
    unshipped();postFails(async()=>response({error:{code:'charge_disputed',message:'fixture'}},400))
    await expect(cancel()).rejects.toMatchObject({status:502,code:'PAYMENT_PROVIDER_ERROR'})
    expect(vo().status).toBe('awaiting_shipment');expect(store.data.stock.get('product-fixture')).toBe(4)
    expect(payment().pendingRefund).toBeUndefined();expect(payment().refundReconciliationRequired).toBeUndefined()
    transport=defaultTransport;expect(await cancel()).toMatchObject({outcome:'refunded'});expect(vo().status).toBe('cancelled')
  })
  test('an interrupted refund is settled after its lease, never re-sent',async()=>{
    fixtures('paid');store.failAudit=true
    await expect(admin(300)).rejects.toThrow('Injected audit failure')
    expect(store.data.refunds.size).toBe(0);expect(payment().pendingRefund).toBeDefined();expect(refundPosts()).toHaveLength(1)
    await expect(admin(300)).rejects.toMatchObject({status:409,code:'REFUND_IN_PROGRESS'})
    expect(await refunds.recover(10)).toEqual([{orderId:'order-fixture',action:'in_progress'}])
    store.clock+=121_000
    expect(await refunds.recover(10)).toEqual([{orderId:'order-fixture',action:'refunded'}])
    expect(store.data.refunds.get('vo-fixture')).toBe(300);expect(vo().history.at(-1).status).toBe('partially_refunded');expect(refundPosts()).toHaveLength(1)
  })
  test('recovery releases a refund Stripe reports as failed',async()=>{
    fixtures('paid');postFails(async init=>{const r=refundFromBody(init,'failed');providerRefunds.push(r);return response(r)})
    await expect(admin(300)).rejects.toMatchObject({code:'REFUND_REQUIRES_RECONCILIATION'})
    expect(await refunds.recover(10)).toEqual([{orderId:'order-fixture',action:'released'}])
    expect(payment().pendingRefund).toBeUndefined();expect(payment().refundReconciliationRequired).toBeUndefined();expect(store.data.refunds.size).toBe(0)
  })
  test('a refund in progress blocks seller fulfilment and transfer queueing',async()=>{
    fixtures('paid');payment().pendingRefund={key:'vb-refund-test-fixture',vendorOrderId:'vo-fixture',amountCents:100,kind:'admin',reason:'r',actor:'a',at:new Date(store.clock).toISOString()}
    await expect(queue()).rejects.toMatchObject({status:409})
    expect(()=>assertFulfillablePayment(payment())).toThrow('still being processed')
  })
  test('test-mode orders (no card charge) cancel in one transaction without calling Stripe',async()=>{
    unshipped();(config as any).allowUnpaidTestOrders=true;store.data.orders.get('order-fixture').payment={status:'paid',provider:'none'}
    expect(await cancel()).toMatchObject({outcome:'refunded',amountCents:1160})
    expect(vo().status).toBe('cancelled');expect(store.data.stock.get('product-fixture')).toBe(5)
    expect(store.data.refundRows).toMatchObject([{provider_ref:''}]);expect(requests).toEqual([])
  })
})
