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
export function framePackets(seq, payload, family = FAMILY_NO_REPLY) {
  const single = framePacket(seq, payload, family);
  if (single.length <= MAX_WRITE) return [single];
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

  // Music mode: 73 MIC DISPLAY pattern fg(3) bg(3) sensitivity brightness.
  //   MIC (byte 1): 01 = the bar's own mic, 00 = app mic (app then streams 74 <volume>).
  //   DISPLAY (byte 2): 0x26 = light bar / strip patterns, 0x27 = light screen (matrix) patterns.
  //   Decompiled ZENGGE app: b[1] = deviceMic ? 1 : 0; b[2] = strip ? 0x26 : 0x27. 16 patterns each.
  //   Legacy callers pass { layout }: 0x27 meant bar mic + screen, 0x26 app mic + strip.
  music: ({ mic, display, layout, effect, fg, bg, sensitivity, brightness }) => {
    mic ??= layout === 0x27 ? 'bar' : 'app';
    display ??= layout === 0x27 ? 'screen' : 'strip';
    return [
      0x73, mic === 'bar' ? 0x01 : 0x00, display === 'screen' ? 0x27 : 0x26, clamp(effect, 1, 16),
      ...fg.map(c => clamp(c, 0, 255)), ...bg.map(c => clamp(c, 0, 255)),
      clamp(sensitivity, 0, 100), clamp(brightness, 0, 100),
    ];
  },

  // App-mic mode: current loudness. The ZENGGE app sends 0-150 (auto-ranged RMS, ≤10 Hz);
  // on our bar 100 already fills all 73 LEDs.
  appVolume: v => [0x74, clamp(v, 0, 150)],

  // "Multi-Color": per-pixel colours + an on-bar animation (decompiled ZENGGE app, e.java):
  //   59 LEN16(=3N+9) RGB×N N_HI N_LO mode speed dir
  // mode: 1 static, 2 running water, 3 strobe, 4 jump, 5 breathe, 6 twinkly. dir: 0/1 reverses.
  // (Older code sent the tail as 00 1E = N 30 by mistake, copied from flux_led captures.)
  zones: (colors, transition, speed, dir = 0) => {
    const n = colors.length, len = 9 + n * 3;
    return [0x59, len >> 8, len & 0xff, ...colors.flat().map(c => clamp(c, 0, 255)),
      n >> 8, n & 0xff, clamp(transition, 1, 6), clamp(speed, 0, 100), dir ? 1 : 0];
  },

  // ---- researched, UNVERIFIED on this bar (exposed only behind the experimental flag) ----

  // Brightness only (b 0-100), meant to keep the running effect.
  brightness: b => { const v = clamp(b, 0, 100); return [0x3b, 0x01, 0, 0, v, 0, v, 0, 0, 0, 0, 0]; },

  // "Settled" two-colour effects: mode 1 solid, 2-10 animated; dir 0 forward / 1 reverse.
  // flux_led captures end 00 00; F0 is tried first.
  settled: ({ mode = 1, fg = [255, 255, 255], bg = [0, 0, 0], speed = 50, dir = 0 }) => [
    0x41, clamp(mode, 1, 10), ...fg.map(c => clamp(c, 0, 255)), ...bg.map(c => clamp(c, 0, 255)),
    clamp(speed, 0, 100), dir ? 1 : 0, 0x00, 0xf0,
  ],

  // Candle flicker. speed is the raw byte 1-31 (inverted: lower = faster), extent 1-3.
  candle: ({ rgb = [255, 120, 20], speed = 16, bright = 100, extent = 2 }) => [
    0x39, 0xd1, ...rgb.map(c => clamp(c, 0, 255)), clamp(speed, 1, 31), clamp(bright, 0, 100), clamp(extent, 1, 3),
  ],
};

// Historical names kept for stored settings: SCREEN = bar's mic, STRIP = app mic.
export const LAYOUT = { STRIP: 0x26, SCREEN: 0x27, BAR_MIC: 0x27, APP_MIC: 0x26 };
export const TRANSITION = { STATIC: 1, RUNNING: 2, STROBE: 3, JUMP: 4, BREATHING: 5, TWINKLE: 6 };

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

export const MODE_BYTE = { STATIC: 0x61, EFFECT: 0x25, MUSIC: 0x62 };

/** 81 MODEL POWER MODE b4 b5 b6 b7 b8 ... */
export function parseState(r) {
  if (r[0] !== 0x81) return null;
  const s = { model: r[1], on: r[2] === 0x23, modeByte: r[3], raw: [...r] };
  if (r[3] === MODE_BYTE.EFFECT) Object.assign(s, { mode: 'effect', effect: r[4], speed: r[5], brightness: r[6] });
  else if (r[3] === MODE_BYTE.MUSIC) Object.assign(s, { mode: 'music', effect: r[4], fg: [r[6], r[7], r[8]] });
  else if (r[3] === MODE_BYTE.STATIC) Object.assign(s, { mode: 'static', rgb: [r[6], r[7], r[8]] });
  else Object.assign(s, { mode: 'other' });
  return s;
}

const IC = { 1: 'WS2812B', 2: 'SM16703', 3: 'SM16704', 4: 'WS2811', 5: 'UCS1903', 6: 'SK6812', 7: 'SK6812 RGBW', 8: 'INK1003', 9: 'UCS2904B' };
const WIRING = ['RGB', 'RBG', 'GRB', 'GBR', 'BRG', 'BGR'];

/** 00 63 PIX_HI PIX_LO 00 SEGMENTS IC WIRING MUSIC_PIX MUSIC_SEG */
export function parseStripConfig(r) {
  const m = r[0] === 0x63 ? [0, ...r] : [...r];
  if (m[1] !== 0x63) return null;
  return {
    pixels: (m[2] << 8) + m[3],
    segments: m[5],
    ic: IC[m[6]] || `type ${m[6]}`,
    wiring: WIRING[m[7]] || `order ${m[7]}`,
    musicPixels: m[8],
    musicSegments: m[9],
  };
}
