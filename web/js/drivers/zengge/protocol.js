// ZENGGE LEDnetWF (model 0xA3, addressable / "Symphony") BLE protocol.
//
// Every packet written to characteristic ff01:
//   00 SEQ 80 00 LEN_HI LEN_LO LEN+1 FAMILY  + payload (payload ends in checksum)
//   FAMILY 0x0A = device replies on ff02 (JSON {"code":0,"payload":"<hex>"}), 0x0B = no reply
//   checksum = sum(payload bytes) & 0xFF
//
// Payloads were confirmed against the bar or taken from flux_led's A2/A3 protocol.

export const SERVICE = 0xffff;
export const WRITE_CHAR = 0xff01;
export const NOTIFY_CHAR = 0xff02;

export const FAMILY_REPLY = 0x0a;
export const FAMILY_NO_REPLY = 0x0b;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));

export function withChecksum(payload) {
  return [...payload, payload.reduce((a, b) => a + b, 0) & 0xff];
}

export function framePacket(seq, payload, family = FAMILY_NO_REPLY) {
  const p = withChecksum(payload);
  return new Uint8Array([0x00, seq & 0xff, 0x80, 0x00, p.length >> 8, p.length & 0xff, (p.length + 1) & 0xff, family, ...p]);
}

/**
 * Split a message that doesn't fit one BLE write (MTU 200 -> 197 bytes) into ZENGGE fragments.
 * Verified on the bar with a 73-LED frame (236 bytes):
 *   first: 40 SEQ 00 00 TOTAL_HI TOTAL_LO CHUNK+1 FAMILY <chunk>
 *   next : 40 SEQ 80|00 INDEX CHUNK_LEN <chunk>      (0x80 marks the last fragment)
 * TOTAL counts payload + checksum, as in single packets.
 */
export const MAX_WRITE = 197;
export function framePackets(seq, payload, family = FAMILY_NO_REPLY, maxWrite = MAX_WRITE) {
  const single = framePacket(seq, payload, family);
  if (single.length <= maxWrite) return [single];
  const p = withChecksum(payload);
  const FIRST = 180, NEXT = 190;
  const chunks = [p.slice(0, FIRST)];
  for (let i = FIRST; i < p.length; i += NEXT) chunks.push(p.slice(i, i + NEXT));
  return chunks.map((ch, k) => {
    const last = k === chunks.length - 1;
    const hdr = k === 0
      ? [0x40, seq & 0xff, last ? 0x80 : 0x00, 0x00, p.length >> 8, p.length & 0xff, (ch.length + 1) & 0xff, family]
      : [0x40, seq & 0xff, last ? 0x80 : 0x00, k, ch.length & 0xff];
    return new Uint8Array([...hdr, ...ch]);
  });
}

// ---- command payloads (without checksum) ----

export const cmd = {
  stateQuery: () => [0x81, 0x8a, 0x8b],
  stripConfigQuery: () => [0x63, 0x12, 0x21, 0x0f],

  power: on => [0x3b, on ? 0x23 : 0x24, 0, 0, 0, 0, 0, 0, 0, 0x32, 0, 0],

  // Hue 0-360, saturation / value 0-100.
  hsv: (h, s, v) => [0x3b, 0xa1, clamp(h / 2, 0, 180), clamp(s, 0, 100), clamp(v, 0, 100), 0, 0, 0, 0, 0, 0, 0],

  // Built-in animated effect ("RBM"): 1-102, 255 = cycle through all. Speed / brightness 0-100.
  // Brightness 0 switches the bar's output off, so it is clamped to at least 1.
  effect: (n, speed, brightness) => [0x42, clamp(n, 1, 255), clamp(speed, 0, 100), clamp(brightness, 1, 100)],

  // Music mode: 73 MIC DISPLAY effect fg(3) bg(3) sensitivity brightness.
  //   MIC (byte 1): 01 = the bar's own mic, 00 = app mic (app then streams 74 <volume>).
  //   DISPLAY (byte 2): 0x26 = light bar patterns (16), 0x27 = light screen patterns (30).
  //   effect 0xFF = auto-cycle through the set. Decompiled ZENGGE app (tf/s, Protocol/d0):
  //   light bar sends the same colour in fg and bg; light screen fg = peak dots, bg = columns.
  //   Legacy callers pass { layout }: 0x27 meant bar mic + screen, 0x26 app mic + strip.
  music: ({ mic, display, layout, effect, fg, bg, sensitivity, brightness }) => {
    mic ??= layout === 0x27 ? 'bar' : 'app';
    display ??= layout === 0x27 ? 'screen' : 'strip';
    const max = display === 'screen' ? 30 : 16;
    const fx = effect === 'auto' || effect === 255 ? 0xff : clamp(effect, 1, max);
    return [
      0x73, mic === 'bar' ? 0x01 : 0x00, display === 'screen' ? 0x27 : 0x26, fx,
      ...fg.map(c => clamp(c, 0, 255)), ...bg.map(c => clamp(c, 0, 255)),
      clamp(sensitivity, 0, 100), clamp(brightness, 0, 100),
    ];
  },
  musicQuery: () => [0x72, 0x00],

  // App-mic mode: current loudness. The ZENGGE app sends 0-150 (auto-ranged RMS, ≤10 Hz);
  // on our bar 100 already fills all 73 LEDs.
  appVolume: v => [0x74, clamp(v, 0, 150)],

  // "Multi-Color": per-pixel colours + an on-bar animation (decompiled ZENGGE app, e.java):
  //   59 LEN16(=3N+9) RGB×N N_HI N_LO mode speed dir
  // mode: 1 static, 2 running water, 3 strobe, 4 jump, 5 breathe, 6 twinkly. dir: 0/1 reverses.
  // Measured (modes.json): 2 rotates the list 1 LED per step but draws it MIRRORED (colors[0] at
  // LED 73) and dir 0 moves toward LED 73; 3 = random-masked frame / dark frame; 4, 5 and 6 all
  // just blank a random 10-20 % of LEDs each tick. Send colours through zonesForBar() below.
  // (Older code sent the tail as 00 1E = N 30 by mistake, copied from flux_led captures.)
  zones: (colors, transition, speed, dir = 0) => {
    const n = colors.length, len = 9 + n * 3;
    return [0x59, len >> 8, len & 0xff, ...colors.flat().map(c => clamp(c, 0, 255)),
      n >> 8, n & 0xff, clamp(transition, 1, 6), clamp(speed, 0, 100), dir ? 1 : 0];
  },

  // "Settled" / Fixed two-colour effects (ZENGGE Protocol/p): 41 mode fg(3) bg(3) speed dir 00 F0.
  // mode 1 = solid fg, 2-10 animated. dir byte 0 = forward, 1 = reverse. No brightness byte:
  // the app scales the colours (HSV value). bg is 0 for modes that ignore it; speed 1 for mode 1.
  settled: ({ mode = 1, fg = [255, 255, 255], bg = [0, 0, 0], speed = 50, dir = 0 }) => [
    0x41, clamp(mode, 1, 10), ...fg.map(c => clamp(c, 0, 255)), ...bg.map(c => clamp(c, 0, 255)),
    clamp(speed, 0, 100), dir ? 1 : 0, 0x00, 0xf0,
  ],
  // Readback of the stored settled mode (Protocol/b.d0(true)).
  settledQuery: () => [0x44, 0x4a, 0x4b, 0xf0],

  // Custom / DIY programme stored and run by the bar (Protocol/b0). 0xA3 is a "Symphony_new_0xa2"
  // device in the app, so it gets the extended layout: 32 steps x 10 bytes
  //   F0 mode(1-34) speed(1-100) fg(3) bg(3) flags(0x80 = whole-strip "section", low bits = dir)
  // unused steps 0F + 9 zeros, then 0F. 322 bytes + checksum = 323 (fragmented by framePackets).
  // { extended: false } gives the 9-byte-step form (291 bytes) used by other Symphony models.
  diy: (steps, { extended = true } = {}) => {
    const out = [0x51];
    for (let i = 0; i < 32; i++) {
      const st = steps[i];
      if (st) {
        out.push(0xf0, clamp(st.mode, 1, 34), clamp(st.speed ?? 50, 1, 100),
          ...(st.fg || [255, 255, 255]).map(c => clamp(c, 0, 255)), ...(st.bg || [0, 0, 0]).map(c => clamp(c, 0, 255)));
        if (extended) out.push((st.section === false ? 0 : 0x80) + (st.dir ? 1 : 0));
      } else {
        out.push(0x0f, ...new Array(extended ? 9 : 8).fill(0));
      }
    }
    out.push(0x0f);
    return out;
  },

  // Solid colour with an on-bar fade (Protocol/b.a0, used by the app's camera mode for 0xA3):
  //   36 D1 R G B 00 T_hi T_lo. T is the fade time (big-endian); the app sends 10.
  fadeColour: (rgb, t = 10) => {
    const tt = clamp(t, 0, 0xffff);
    return [0x36, 0xd1, ...rgb.map(c => clamp(c, 0, 255)), 0x00, tt >> 8, tt & 0xff];
  },

  // Favourites playlist (Protocol/s): 43 id x 50 (zero-padded) speed brightness. The bar cycles
  // the listed built-in (42) effects by itself.
  favCycle: (ids, speed, brightness) => {
    const list = ids.slice(0, 50).map(n => clamp(n, 1, 100));
    while (list.length < 50) list.push(0);
    return [0x43, ...list, clamp(speed, 0, 100), clamp(brightness, 1, 100)];
  },

  // Strip setup (Protocol/b.C): 62 px16 seg16 ic order musicPx musicSeg F0. The bar needs a
  // reconnect / power cycle before the new layout applies.
  stripConfigSet: ({ pixels, segments = 1, ic = 1, order = 2, musicPixels, musicSegments }) => {
    const px = clamp(pixels, 1, 300), seg = clamp(segments, 1, Math.floor(2048 / px));
    const mpx = clamp(musicPixels ?? Math.min(px, 150), 1, 150);
    const mseg = clamp(musicSegments ?? Math.min(seg, 64), 1, Math.min(64, Math.floor(960 / mpx)));
    return [0x62, px >> 8, px & 0xff, seg >> 8, seg & 0xff, clamp(ic, 0, 255), clamp(order, 0, 11), mpx, mseg, 0xf0];
  },

  // Clock (Protocol/b.D): 10 14 yy mm dd hh mi ss weekday(Mon=1..Sun=7) 00 0F. Sent on connect.
  clock: (d = new Date()) => [0x10, 0x14, d.getFullYear() - 2000, d.getMonth() + 1, d.getDate(),
    d.getHours(), d.getMinutes(), d.getSeconds(), d.getDay() || 7, 0x00, 0x0f],

  // Read-only queries (reply layouts only partly known; shown raw in Advanced).
  powerOnQuery: () => [0x32, 0x3a, 0x3b, 0x0f],     // reply xx 32 a b c d cks (Protocol/b.a.a)
  remoteQuery: () => [0x2b, 0x2c, 0x2d],            // reply 2B mode ... (14 bytes)
  timersQuery: () => [0x22, 0x2a, 0x2b, 0x0f],      // reply 88/94 bytes: 6 slots

  // ---- researched, UNVERIFIED on this bar (exposed only behind the experimental flag) ----

  // Brightness only (b 0-100), meant to keep the running effect.
  brightness: b => { const v = clamp(b, 0, 100); return [0x3b, 0x01, 0, 0, v, 0, v, 0, 0, 0, 0, 0]; },

  // Candle flicker. speed is the raw byte 1-31 (inverted: lower = faster), extent 1-3.
  candle: ({ rgb = [255, 120, 20], speed = 16, bright = 100, extent = 2 }) => [
    0x39, 0xd1, ...rgb.map(c => clamp(c, 0, 255)), clamp(speed, 1, 31), clamp(bright, 0, 100), clamp(extent, 1, 3),
  ],
};

// Historical names kept for stored settings: SCREEN = bar's mic, STRIP = app mic.
export const LAYOUT = { STRIP: 0x26, SCREEN: 0x27, BAR_MIC: 0x27, APP_MIC: 0x26 };
export const TRANSITION = { STATIC: 1, RUNNING: 2, STROBE: 3, JUMP: 4, BREATHING: 5, TWINKLE: 6 };

/**
 * Colours in LED order (colors[0] = LED 1, as painted and as static mode 1 shows them) -> the list
 * to put in a 59 packet. Running water (2) draws its list mirrored (at start LED k shows
 * list[N-1-k]), so it is reversed here and the bar starts exactly as painted; dir 0 then runs the
 * pattern toward LED N, dir 1 toward LED 1. Other modes are not mirrored.
 */
export const zonesForBar = (colors, transition) => (transition === TRANSITION.RUNNING ? [...colors].reverse() : colors);

// ---- replies ----

export function hexToBytes(hex) {
  return new Uint8Array((hex.match(/../g) || []).map(x => parseInt(x, 16)));
}

/** Pull the inner payload out of a notification (JSON-wrapped on this firmware). */
export function unwrapNotification(bytes) {
  try {
    const json = JSON.parse(new TextDecoder().decode(bytes.slice(8)));
    if (json.payload) return hexToBytes(json.payload);
  } catch { /* not JSON: fall through */ }
  return bytes.slice(8);
}

export const MODE_BYTE = { STATIC: 0x61, EFFECT: 0x25, MUSIC: 0x62, DIY: 0x60 };

/** 81 MODEL POWER MODE b4 b5 b6 b7 b8 ... */
export function parseState(r) {
  if (r[0] !== 0x81) return null;
  const s = { model: r[1], on: r[2] === 0x23, modeByte: r[3], raw: [...r] };
  if (r[3] === MODE_BYTE.EFFECT) Object.assign(s, { mode: 'effect', effect: r[4], speed: r[5], brightness: r[6] });
  else if (r[3] === MODE_BYTE.MUSIC) Object.assign(s, { mode: 'music', effect: r[4], fg: [r[6], r[7], r[8]] });
  else if (r[3] === MODE_BYTE.STATIC && r[4] >= 1 && r[4] <= 10) Object.assign(s, { mode: 'settled', settled: r[4], speed: r[5], fg: [r[6], r[7], r[8]], bg: [r[9], r[10], r[11]] });
  else if (r[3] === MODE_BYTE.STATIC) Object.assign(s, { mode: 'static', rgb: [r[6], r[7], r[8]] });
  else if (r[3] === MODE_BYTE.DIY) Object.assign(s, { mode: 'diy' });
  else Object.assign(s, { mode: 'other' });
  return s;
}

// IC lists from the app's A3 strip settings (ue/i.m): RGB list unless the reply's first byte is 1.
export const IC_RGB = { 1: 'WS2812B', 2: 'SM16703', 3: 'SM16704', 4: 'WS2811', 5: 'UCS1903', 6: 'SK6812', 7: 'SK6812 RGBW', 8: 'INK1003', 9: 'UCS2904B', 10: 'JY1903', 11: 'WS2812E', 38: 'WS2815F' };
export const IC_RGBW = { 1: 'WS2812B', 2: 'WS2811', 3: 'UCS1903', 4: 'SK6812', 5: 'SK6812 RGBW', 6: 'INK1003', 7: 'UCS2904B' };
export const ORDER_RGB = ['RGB', 'RBG', 'GRB', 'GBR', 'BRG', 'BGR'];
export const ORDER_RGBW = ['RGBW', 'RBGW', 'GRBW', 'GBRW', 'BRGW', 'BGRW', 'WRGB', 'WRBG', 'WGRB', 'WGBR', 'WBRG', 'WBGR'];
export const STRIP_LIMITS = { pixels: 300, total: 2048, musicPixels: 150, musicSegments: 64, musicTotal: 960 };

/** STATUS 63 PIX16 SEG16 IC ORDER MUSIC_PIX MUSIC_SEG (SymphonySettingForA3). STATUS 1 = RGBW list. */
export function parseStripConfig(r) {
  const m = r[0] === 0x63 ? [0, ...r] : [...r];
  if (m[1] !== 0x63 || m.length < 10) return null;
  const rgbw = m[0] === 1;
  const icId = m[6], orderId = m[7];
  return {
    pixels: (m[2] << 8) + m[3],
    segments: (m[4] << 8) + m[5],
    icId, orderId, rgbw,
    ic: (rgbw ? IC_RGBW : IC_RGB)[icId] || `type ${icId}`,
    wiring: (rgbw ? ORDER_RGBW : ORDER_RGB)[orderId] || `order ${orderId}`,
    musicPixels: m[8],
    musicSegments: m[9],
  };
}

/** 72 MIC DISPLAY EFFECT FG(3) BG(3) SENS BRIGHT (music query reply, mirrors 73). */
export function parseMusic(r) {
  if (r[0] !== 0x72 || r.length < 12) return null;
  return {
    source: r[1] === 1 ? 'bar' : 'app', display: r[2] === 0x27 ? 'screen' : 'strip',
    pattern: r[3] === 0xff ? 'auto' : r[3], fg: [r[4], r[5], r[6]], bg: [r[7], r[8], r[9]],
    sensitivity: r[10], brightness: r[11],
  };
}

/** Settled readback (tf/q2 i0): [2] mode, [3-5] fg, [6-8] bg, [9] speed, [10] dir (0 forward). */
export function parseSettled(r) {
  const i = r[0] === 0x44 ? -1 : r[1] === 0x44 ? 0 : null;
  if (i === null || r.length < 12 + i) return null;
  const at = k => r[k + i];
  if (at(2) < 1 || at(2) > 10) return null;
  return { mode: at(2), fg: [at(3), at(4), at(5)], bg: [at(6), at(7), at(8)], speed: at(9), dir: at(10) ? 1 : 0 };
}

/** Power-on behaviour reply (Protocol/b.a.a): xx 32 a b c d cks. Meaning of the codes is unverified. */
export function parsePowerOn(r) {
  if (r.length < 6 || r[1] !== 0x32) return null;
  return { codes: [r[2], r[3], r[4], r[5]], raw: [...r] };
}
export const rawReply = first => r => (r[0] === first || r[1] === first ? { raw: [...r] } : null);
