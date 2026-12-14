// Prints a new VAPID key pair for web push (lib/web-push.ts). Set the three values on Railway; never commit them.
//   bun src/jobs/vapid-keys.ts
// The private key is shown once, here only; the public key is also served to browsers by GET /api/push/config.
import { generateVapidKeys } from '../lib/web-push'

const k = generateVapidKeys()
console.log(`VAPID_PUBLIC_KEY=${k.publicKey}`)
console.log(`VAPID_PRIVATE_KEY=${k.privateKey}`)
console.log('VAPID_SUBJECT=mailto:support@voxbazaar.com')
