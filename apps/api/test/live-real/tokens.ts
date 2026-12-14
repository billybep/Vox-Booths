import { liveKitToken, readLiveKit } from '../../src/lib/livekit'
const secret = (await Bun.file(process.env.VBX_LK_WORK + '/secret').text()).trim()
const cfg = readLiveKit({ LIVEKIT_URL: 'ws://127.0.0.1:7880', LIVEKIT_API_KEY: 'APIvoxtest', LIVEKIT_API_SECRET: secret })!
if (!cfg) throw new Error('config refused')
const room = 'booth-shp_test-live_1'
const out = {
  url: cfg.url,
  seller: liveKitToken(cfg, { room, identity: 'seller_shp_test', name: 'Clay & Co', publish: true }),
  viewer: liveKitToken(cfg, { room, identity: 'viewer_1', name: 'Ana', publish: false }),
  otherRoom: liveKitToken(cfg, { room: 'another-room', identity: 'viewer_2', publish: false }),
  forged: liveKitToken({ ...cfg, apiSecret: 'x'.repeat(48) }, { room, identity: 'viewer_3', publish: false }),
}
await Bun.write(process.env.VBX_LK_WORK + '/tokens.json', JSON.stringify(out))
console.log('tokens ok')
