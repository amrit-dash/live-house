# Home hub redesign — spec (v2)

Goal: turn the single-device LED bar app into **"Home"**, a vanilla-JS PWA that controls every smart device in the flat from one interface. The ZENGGE LED bar is the first device driver. Must work in Chrome on Mac and in the Bluefy browser on iPhone (Web Bluetooth). Shareable with flatmates (phase 1: static hosting + share links). No build step, no framework, ES modules only.

Old app is in git commit `63bdcd3` for reference (index.html, styles.css, js/*.js). New code lives in the layout below; old files get deleted at the end.

## Hard facts about the bar (verified on hardware — do not change)

- ZENGGE LEDnetWF, model 0xA3 "Symphony", 73 WS2812B LEDs, GRB. LED 1 = controller end. User mounted it with LED 1 on the RIGHT (`flip` setting, default true).
- BLE service 0xffff, write ff01, notify ff02. Packet `00 SEQ 80 00 LEN_HI LEN_LO LEN+1 FAMILY payload checksum` (sum&0xFF). FAMILY 0x0A expects reply (JSON `{"code":0,"payload":"hex"}` after 8-byte header), 0x0B no reply.
- Packets > 197 bytes MUST be fragmented (existing `framePackets`). Oversized writes freeze the bar until power-cycled.
- Commands (payload before checksum):
  - power `3B 23|24 0 0 0 0 0 0 0 32 0 0`
  - colour `3B A1 H/2 S V 0 0 0 0 0 0 0` (S,V 0-100)
  - effect `42 n speed bright` n 1..100, 255 = cycle all. bright 0 = off, so clamp ≥1.
  - music `73 MIC DISPLAY effect fg(3) bg(3) sens bright`. MIC byte1: 01 bar's own mic, 00 app mic (app streams `74 v` 0-150). DISPLAY byte2: 0x26 light bar = 16 patterns (only 11, 14, 15 use the colour; app sends it in fg AND bg), 0x27 light screen = 30 patterns (10 looks × still/scroll ←/scroll →; fg = peak dots, bg = column colour, used by 19-24, 28-30). effect 0xFF = auto-cycle. App default sensitivity 100, resend debounced 300 ms. Query `72 00` → reply mirrors 73.
  - app volume `74 v`. Measured response is non-linear: v 25→15 LEDs lit, 50→15, 75→61, 100→73.
  - zones/per-LED `59 LEN_HI LEN_LO RGB×73 00 1E transition speed 00`; transitions that work: 1 static, 2 running water (moves LED1→LED73 only), 3 strobe. 4 jump does nothing, 5 breathing barely dims. No brightness byte: scale RGB.
  - state `81 8A 8B` (reply family 0x0A) → `81 A3 power(23 on/24 off) mode(61 static,25 effect,62 music,24/other zones) ...`
  - strip config get `63 12 21 0F` → `status 63 px16 seg16 ic order musicPx musicSeg` (status 1 = RGBW IC list); set `62 px16 seg16 ic order musicPx musicSeg F0` (px ≤ 300, px×seg ≤ 2048, musicPx ≤ 150, musicSeg ≤ 64, product ≤ 960); applies after reconnect/power cycle.

### From the decompiled ZENGGE app (byte layouts certain, not all tried on hardware)
- Fixed / two-colour `41 mode(1-10) fg(3) bg(3) speed dir 00 F0`: dir 0 forward, 1 reverse; no brightness byte (scale colours); app sends speed 1 for mode 1 and bg 0 for modes that ignore it. Readback `44 4A 4B F0`: [2] mode, [3-5] fg, [6-8] bg, [9] speed, [10] dir. `81` reply mode 0x61 with byte4 1-10 = settled.
- Multi-colour `59 len16 RGB×N N16 mode speed dir`, mode 1 static, 2 running, 3 strobe, 4 jump, 5 breathe, 6 twinkle.
- DIY programme `51` + 32 steps, stored and run by the bar (state mode byte 0x60). The app treats 0xA3 as a `Symphony_new_0xa2` device → extended steps of 10 bytes `F0 mode(1-34) speed fg(3) bg(3) flags` (flags 0x80 = whole strip, +1 = reverse); unused `0F`+9×00; then `0F` + checksum = 323 bytes (fragmented). Other models: 9-byte steps, 291 bytes (`cmd.diy(steps, { extended: false })`). Step mode names = the app's 33 preview simulators (34 has none).
- Favourites playlist `43 id×50 (zero-padded) speed bright`: the bar cycles the listed 42-effects.
- Clock `10 14 yy mm dd hh mi ss weekday(Mon=1) 00 0F`, sent on connect.
- Read-only for now (values not decoded): power-on `32 3A 3B 0F` (set would be `31 a b c d 0F`), remote `2B 2C 2D`.
- On-bar schedule (6 timers, run from the bar's own clock; `js/drivers/zengge/timers.js`, UI `js/ui/schedule.js` in Settings → Schedule). Not yet tried on the bar.
  - Get `22 2A 2B 0F` → 88 bytes `HH 22 <6×14-byte slots> XX cks`. Set `21 <6 slots> 00 F0` + cks (88 bytes, one write); the driver reads back after writing.
  - Slot: [0] `F0` enabled / `0F` disabled (unused = `0F` + 13×00) · [1-3] yy-2000 mm dd for a one-shot, 0 when repeating · [4] hh [5] mi [6] ss(0) · [7] days Mon 02 Tue 04 Wed 08 Thu 10 Fri 20 Sat 40 Sun 80 (0 = once; bit = 1<<day, Mon=1) · [8] action `61` colour / `25` effect / `00` on with last state · [9-12] colour `R G B 00`, effect `speed(1-100) effect(1-100) brightness(0-100) 00` · [13] `F0` turn on / `0F` turn off (bytes 8-12 zero).
  - A one-shot gets the next occurrence of its time (today or tomorrow). Past one-shots stay stored but never fire again.
  - Newer `E0 06/08/0A/0D` timer queries exist for this product family but have no known layout; unused.
- Measured timings: running water speed→LEDs/s: 1→1.9, 25→3.16, 50→5.91, 75→16.12, 100→55.43. Strobe period: 1→3.58 s, 50→1.07 s, 100→0.068 s.
- The bar renders app-streamed frames at only ~10 fps → smooth motion must come from on-bar animation.
- One BLE connection at a time. A phone running the ZENGGE app grabs it.

### Researched but UNVERIFIED commands (behind the `experimental` flag + probe buttons in Settings → Advanced)
- `3B 01 00 00 b 00 b 00 00 00 00 00` — brightness only (b 0-100), keeps the running effect. If it dims zones mode it becomes the global dimmer.
- `39 D1 R G B speed(1-31, inverted) bright extent(1-3)` — candle flicker.

## Effects knowledge (from camera data + research)

No official names exist (ZENGGE app numbers them 1-100). Effects cycle the same motion through colours (likely R,G,B,Y,M,C,W) — our 8 s recordings never saw full cycles, so **do not claim exact colours**. Show each effect as `#n` + family label. Families:
- Rainbow flow: 1, 3, 255(cycle all)
- Colour-cycling dot: 2, 12, 18-23; 16 crossing dots
- Dot train / dashes / comets: 7, 9, 13
- Running stripes (two colours): 24-28
- Wipe / fill: 6, 8, 10, 11, 14, 15, 17, 36-42, 57-63, 97
- Streak on background: 43-49
- Slow single dot: 50-56; on coloured background: 64-67, 96
- Moving band (~8 LEDs): 68-73
- Twin dots on background: 74-79
- Curtains centre-out / ends-in: 4, 5, 29-35, 80-86, 98-100
- Twinkle: 87-92
- Whole bar: 93 fade (all colours), 94 breathing, 95 jump (7 colours)
Preview = procedural animation per family using the measured speed table, cycling R,G,B,Y,M,C,W per pass. Label it "approximate".

Music patterns: 16 for bar's mic, 16 for app mic. Known roughly (from earlier recordings, low confidence): bar-mic 7-12 are volume bars with peak dot; app-mic 6,8,9,10 volume bars, 4-5 sparkles, 13 bursts, 16 colour streaks. Show as "Pattern n" with these hints only.

## File layout (new)

```
index.html  styles.css  sw.js  manifest.webmanifest  icon*.{svg,png}
js/main.js                      boot, hash router (#/ , #/d/<id>, #/settings), toasts       [UI agent]
js/core/store.js                persistence + migration + share links                      [UI agent]
js/core/audio.js                AudioEngine + createVolumeFeed                             [audio agent]
js/core/render.js               BarRenderer (canvas)                                       [render agent]
js/ui/home.js                   Home screen                                                [UI agent]
js/ui/ledbar.js                 LED bar device screen                                      [UI agent]
js/ui/components.js             slider, power button, segmented, sheet, toast helpers      [UI agent]
js/drivers/registry.js          driver registry                                            [driver agent]
js/drivers/zengge/protocol.js   commands (existing + new)                                  [driver agent]
js/drivers/zengge/ble.js        transport (rewrite with fixes)                             [driver agent]
js/drivers/zengge/driver.js     ZenggeBar device driver                                    [driver agent]
js/drivers/zengge/catalog.js    effect families, music pattern hints                       [render agent]
js/drivers/zengge/preview.js    makeSource(mode) procedural frame sources                  [render agent]
js/drivers/zengge/scenes.js     scene recipes + scene engine + scene previews              [scene agent]
```

## Shared data model

```js
// A "mode" = what the bar is doing. Brightness is NOT inside the mode; it is global per device.
{ kind: 'colour', h: 0-360, s: 0-100 }
{ kind: 'effect', n: 1-100|255, speed: 1-100 }
{ kind: 'music',  source: 'bar'|'app', display: 'strip'|'screen', pattern: 1-16, fg: [r,g,b], bg: [r,g,b], sensitivity: 1-100 }
{ kind: 'scene',  id: 'fire'|..., speed: 1-100 }             // built-in dynamic scenes
{ kind: 'pixels', colors: [[r,g,b] × 73], transition: 1-6, speed: 1-100, dir: 0|1 }   // custom / saved
{ kind: 'settled', mode: 1-10, fg, bg, speed: 1-100, dir: 0|1 }          // two-colour (41)
{ kind: 'diy', steps: [{ mode: 1-34, speed, fg, bg, dir }] }            // programme stored on the bar (51)
{ kind: 'favcycle', ids: [1-100 …], speed }                              // playlist (43)
// music: display 'strip'|'screen', pattern 1-16|1-30|'auto'
// device state
{ on: bool, brightness: 1-100, mode }
```

## Module interfaces (contracts — implement exactly)

### js/core/render.js
```js
export class BarRenderer {
  constructor(canvas, { bloom = true, dots = true } = {})
  flip: boolean                  // draw LED 1 on the right when true
  draw(frame: Float32Array)      // n*3 floats, LINEAR light 0..1 (= byte/255 × brightness), LED 1 first
}
export function drawThumb(canvas, frame, flip)  // cheap static strip for cards
```
Must use a tone-map/gamma LUT (linear→sRGB) so dim LEDs still read; no per-LED gradients per frame; HiDPI; ResizeObserver.

### js/drivers/zengge/preview.js
```js
export function makeSource(mode, { n = 73, audio = null } = {})  // returns (t: seconds, out: Float32Array(n*3)) => void
```
out is linear 0..1 at FULL brightness (caller multiplies by brightness). Covers colour, effect (by family from catalog.js), music (uses `audio.level`/`audio.beat` if audio live, else synthetic 120 BPM groove), scene (delegate to `scenePreview` from scenes.js), pixels (static / running at measured speed / strobe at measured period).

### js/drivers/zengge/catalog.js
```js
export const EFFECTS  // [{ n, family: 'rainbow'|'dot'|..., label: 'Rainbow flow', desc }] for 1..100 and 255
export const FAMILIES // { id: { label, desc } }
export const MUSIC    // { bar: [{pattern, label}], app: [...] } 16 each
export const runSpeed(speed) -> LEDs/s ; strobePeriod(speed) -> s   (log-interpolated measured tables)
```

### js/drivers/zengge/scenes.js
```js
export const SCENES  // [{ id, name, blurb, swatch: ['#hex',...] }]  (Fire, Ocean, Aurora, Sunset, Forest, Police, Ambulance, Storm, Candle, Party, Day cycle, Neon, Rainbow)
export function createSceneEngine({ send, cmd, n = 73 })
  // returns { play(id, { speed, brightness }), stop(), setBrightness(b), setSpeed(s), get current }
  // send(payloadArray) => Promise   (driver's send; payload without checksum)
export function scenePreview(id, { n = 73 }) // (t, out) => void, linear 0..1, approximates what the engine does
```

### js/core/audio.js
```js
export class AudioEngine extends EventTarget {
  state: 'off'|'starting'|'live'|'suspended'|'blocked'|'unsupported'   // 'state' event on change
  level 0..1, beat 0..1, beats (counter), bass 0..1                      // 'frame' event ~50 Hz
  sensitivity 0..100
  start(): Promise<boolean>   // call from a user tap; idempotent
  stop()
}
export const audio = new AudioEngine()   // singleton
export function createVolumeFeed(engine, { send, curve })   // { start(), stop(), running }
```

### js/drivers/zengge/driver.js
```js
export class ZenggeBar extends EventTarget {
  static type = 'zengge-bar'; static label = 'LED bar'
  static capabilities = { power: true, brightness: true, colour: true, effects: true, scenes: true, music: true, pixels: true }
  constructor(record)          // record = { id, type, name, room, settings: { flip, experimental } , ble: { deviceId } }
  status                       // 'disconnected'|'connecting'|'connected'   ('status' event)
  state                        // { on, brightness, mode }  desired state ('state' event on change)
  barState                     // last parsed 81 reply or null
  pixels                       // 73 by default, from strip config
  log                          // array of {t, level, text} last 200 ('log' event)
  static async pair()          // navigator.bluetooth.requestDevice → returns { deviceId, name } (user gesture)
  async connect({ interactive = false })   // reconnect known device (getDevices) or prompt when interactive
  disconnect()
  setPower(on) ; setBrightness(b) ; apply(mode)   // latest-wins, debounced, power-on guard
  probe(name)                  // experimental command probes: 'brightness3B01', 'settled41', 'candle39'
}
```
Driver internally: scene engine for `scene`, volume feed for `music` with source 'app' (only while connected; stops on mode change / power off / disconnect; slider changes don't restart it; resend 73 debounced 150 ms), brightness applied per mode (colour → V, effect/music → byte, scene → engine.setBrightness, pixels → RGB scale `(b/100)^2.2`, keep non-zero channels ≥1). Throttle resends to ≤ 1 per 150 ms (latest wins).

### js/drivers/registry.js
```js
export const drivers = { 'zengge-bar': { Driver: ZenggeBar, ui: () => import('../ui/ledbar.js') } }
```

### js/core/store.js
```js
// localStorage 'home.v1' = { household: { name }, devices: [record], scenes: [ {id, name, deviceType, mode} ], favourites: [ {deviceId, mode, name} ], ui: {...} }
// migrate from 'ledbar.v1' (old saved scenes → scenes; flip → device settings)
export const store ; export function save() ; export function exportShare(obj) -> url ; export function readShareFromHash()
```

## UI spec

Visual direction "instrument panel": matte warm near-black, the only saturated colour comes from the devices. No glassmorphism, no purple gradients, no uppercase eyebrows.
Tokens: `--bg:#0c0b0a --surface:#151412 --raised:#1d1b18 --line:#2a2724 --line-strong:#3a3632 --text:#f2efe9 --dim:#a39d93 --faint:#6b665e --on:#f5c26b --ok:#7bc47f --warn:#e0a84e --err:#e5695b`, per-tile `--device` (live colour). Type: system stack, scale 12/13/15/17/22/34, weights 450/600, tabular numerals, sentence case. Spacing 4/8/12/16/24/32; radii 10/16/24; hairline borders. Inputs ≥16px (no iOS zoom). Touch targets ≥44px. Respect reduced motion. Safe-area insets.

**Home** (`#/`): household name; favourites row (chips, tap = apply); device tiles grouped by room: name, state line ("Fire · 60%"), power toggle, drag-to-set brightness, live mini strip; "Add device" tile (pairs a bar). Connection chip per tile ("Tap to connect" / "Connected" / "Busy — another phone?").

**LED bar screen** (`#/d/<id>`): sticky header: back, name, connection chip, big live bar preview (one view — what the app believes the bar is showing), power button, ONE brightness slider (always visible). Then a segmented control: Scenes · Colour · Effects · Music · Custom. Settings behind a gear (rename, room, orientation flip, forget device, share, Advanced: log, state readout, experimental probes).
- Scenes: grid of scene cards (palette swatch, name), tap applies; speed slider for the active scene; saved custom scenes below; star to favourite; long-press/⋯ menu rename/delete/share.
- Colour: hue/sat picker + swatches.
- Effects: family filter chips + numbered tiles with family label and live mini preview on hover/visible; speed slider; favourites.
- Music: source toggle "Bar's mic" / "This phone/laptop" ; if app: a mic chip showing engine state + live meter, "Tap to enable mic" when not live; sensitivity; colour + background pickers (note: "some patterns ignore colours"); pattern grid.
- Custom (pixel painter): drag-select LEDs, fill/gradient/rainbow/off, motion (still/flow/flash) + speed, Save as scene. Painting sends live (throttled).

Remove: dual preview/live canvases, sweep toggle, LEDs-in-preview slider, separate brightness sliders, "Laptop mic in preview", Default card (replaced by favourites + "Startup" isn't needed), namer inputs under grids.

**Sharing**: Settings → "Share with flatmates": shows link (+ copy) containing base64url JSON of household (device names/rooms, saved scenes, favourites — never BLE ids) in `#import=...`. Opening it shows an import sheet. Help text: each flatmate pairs the bar once on their own phone; iPhone needs Bluefy; only one phone connected at a time — app disconnects after 2 min idle when another person may want it (setting). Hosting: GitHub Pages (HTTPS required for Web Bluetooth).

Router: hash based. Mobile (<900px): single column, bottom bar (Home, Scenes favourite, Settings). Desktop: left sidebar with rooms/devices + content.

## Roadmap: more device types (2026-12-03)

Every driver declares a `transport`:
- `ble` — the browser talks to the device directly (Web Bluetooth). LED bar today; Godrej aer smart air freshener next (protocol to reverse-engineer).
- `bridge` — Wi-Fi/LAN devices (Android TV / Airtel Xstream box, smart TVs, local-API plugs). Browsers cannot open raw TCP/UDP sockets or call `http://` LAN devices from an HTTPS page, so a small always-on **Live House bridge** (Node, on a Raspberry Pi / spare Mac / mini PC at home) talks to them and to Firestore. The web app writes commands to Firestore; the bridge executes them and writes back state. The same bridge can also hold a BLE connection so the LED bar works from anywhere and from Google Home.
- `cloud` — devices with a vendor cloud (Tuya/Smart Life plugs and extension boards, etc.): Firebase Cloud Functions call the vendor API with secrets kept server-side (needs Blaze).

Google Home: Cloud-to-cloud integration (Google Home Developer Console) with fulfilment in Cloud Functions → Firestore → bridge/cloud drivers. Household members added in Google Home control everything from Nest/voice.
