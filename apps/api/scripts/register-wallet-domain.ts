// Usage: bun scripts/register-wallet-domain.ts vox-booths-web.netlify.app
// Registers the storefront domain with Stripe (test mode only, guarded by lib/services.ts) so the Payment Element can
// show Apple Pay and Google Pay. Needs the same Stripe test configuration as the API.
import { registerWalletDomain } from '../src/lib/wallet-domains'
import { stripe } from '../src/lib/services'

const arg = process.argv[2]
if (!arg) { console.error('Usage: bun scripts/register-wallet-domain.ts <domain>'); process.exit(2) }
try { console.log(JSON.stringify(await registerWalletDomain(arg, stripe as any))) }
catch (e: any) { console.error(e?.code || e?.message || 'failed'); process.exit(1) }
