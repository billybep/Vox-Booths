// Real LiveKit check: tokens from apps/api/src/lib/livekit.ts against a local livekit-server 1.9.1, two Chromium pages.
const { chromium } = require('playwright'); const http = require('http'); const fs = require('fs'); const path = require('path')
const T = JSON.parse(fs.readFileSync(path.join(process.env.VBX_LK_WORK, 'tokens.json'), 'utf8'))
const srv = http.createServer((q, r) => { const f = q.url === '/' ? path.join(__dirname, 'page.html') : q.url === '/livekit-client.umd.js' ? path.join(path.dirname(require.resolve('livekit-client')), 'livekit-client.umd.js') : null; try { if (!f) throw 0; r.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }); r.end(fs.readFileSync(f)) } catch { r.writeHead(404); r.end() } })
let pass = 0, fail = 0; const check = (n, c, i = '') => { if (c) { pass++; console.log('PASS ' + n) } else { fail++; console.log('FAIL ' + n + ' :: ' + JSON.stringify(i)) } }
;(async () => {
  await new Promise((r) => srv.listen(8099, '127.0.0.1', r))
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
  const ctx = await browser.newContext({ permissions: ['camera', 'microphone'] })
  const seller = await ctx.newPage(), viewer = await ctx.newPage(), other = await ctx.newPage(), forged = await ctx.newPage()
  for (const p of [seller, viewer, other, forged]) { await p.goto('http://127.0.0.1:8099/'); await p.waitForFunction(() => !!window.LivekitClient) }
  // Seller publishes camera + microphone (the same calls as src/seller/Live.tsx).
  const s = await seller.evaluate(async ({ url, token }) => {
    const { Room, Track } = window.LivekitClient; const room = new Room(); window.room = room
    await room.connect(url, token); await room.localParticipant.enableCameraAndMicrophone()
    const cam = room.localParticipant.getTrackPublication(Track.Source.Camera), mic = room.localParticipant.getTrackPublication(Track.Source.Microphone)
    let screen = 'allowed'; try { await room.localParticipant.setScreenShareEnabled(true) } catch (e) { screen = 'refused: ' + (e.message || e).toString().slice(0, 80) }
    return { cam: !!cam?.track, mic: !!mic?.track, screen, perms: room.localParticipant.permissions }
  }, { url: T.url, token: T.seller })
  check('the seller token connects and publishes camera and microphone', s.cam && s.mic, s)
  check('the seller cannot share the screen (camera and microphone only)', s.screen.startsWith('refused'), s.screen)
  // Viewer subscribes (the same calls as src/features/live.tsx LiveViewer).
  const v = await viewer.evaluate(async ({ url, token }) => {
    const { Room, RoomEvent, Track } = window.LivekitClient; const room = new Room(); window.room = room
    const got = new Promise((res) => { room.on(RoomEvent.TrackSubscribed, (t) => { if (t.kind === Track.Kind.Video) { t.attach(document.getElementById('v')); res('video') } }); setTimeout(() => res('timeout'), 15000) })
    await room.connect(url, token)
    const kind = await got
    await new Promise((r) => setTimeout(r, 2500))
    const el = document.getElementById('v')
    let publish = 'allowed'; try { await room.localParticipant.setCameraEnabled(true) } catch (e) { publish = 'refused' }
    const pubs = room.localParticipant.trackPublications.size
    return { kind, width: el.videoWidth, height: el.videoHeight, publish, pubs, canPublish: room.localParticipant.permissions?.canPublish, seen: [...room.remoteParticipants.keys()] }
  }, { url: T.url, token: T.viewer })
  check('the viewer token receives the seller’s video', v.kind === 'video' && v.width > 0 && v.height > 0, v)
  check('the viewer cannot publish (subscribe-only grant)', v.canPublish === false && v.pubs === 0, v)
  const sellerSees = await seller.evaluate(() => [...window.room.remoteParticipants.keys()])
  check('the viewer is hidden from the seller (no participant shown)', sellerSees.length === 0, sellerSees)
  check('the viewer sees the seller', v.seen.includes('seller_shp_test'), v.seen)
  const o = await other.evaluate(async ({ url, token }) => { const { Room } = window.LivekitClient; const room = new Room(); await room.connect(url, token); await new Promise((r) => setTimeout(r, 1500)); return room.remoteParticipants.size }, { url: T.url, token: T.otherRoom })
  check('a token for another room sees nobody from this booth', o === 0, o)
  const f = await forged.evaluate(async ({ url, token }) => { const { Room } = window.LivekitClient; try { await new Room().connect(url, token); return 'connected' } catch (e) { return 'refused' } }, { url: T.url, token: T.forged })
  check('a token signed with the wrong secret is refused', f === 'refused', f)
  await browser.close(); srv.close()
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(1) })
