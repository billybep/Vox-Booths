// Usage: bun run stripe:smoke -- --run
// Stripe sandbox smoke test before a deploy that touches Stripe (docs/STRIPE_SMOKE_TEST.md). Uses the same Stripe TEST
// configuration as the API (Railway variables); the transport refuses anything else. Creates a seller test account and a
// $12.34 test payment, refunds the payment and closes the account. Prints PASS/FAIL per step with Stripe's own message.
if (!process.argv.includes('--run')) {
  console.log('Stripe smoke test (test mode only). It creates a seller test account and a $12.34 test payment in the Stripe')
  console.log('TEST account, refunds the payment and closes the account. Run again with --run to start.')
  process.exit(2)
}
// Loaded only now: the API configuration (Railway variables) is checked when these modules load.
const [{ env }, { stripe }, { STRIPE_API_VERSION }, { runStripeSmoke, smokeReport }] = await Promise.all([
  import('../src/lib/env'), import('../src/lib/services'), import('../src/lib/stripe-test-config'), import('../src/lib/stripe-smoke')])
const steps = await runStripeSmoke(stripe as any, { stripeTestAccountId: env.stripeTestAccountId || '', stripeTestCredentialDigest: env.stripeTestCredentialDigest || '',
  apiVersion: STRIPE_API_VERSION, webUrl: env.webUrl })
const report = smokeReport(steps)
console.log(report.text)
process.exit(report.ok ? 0 : 1)
export {}
