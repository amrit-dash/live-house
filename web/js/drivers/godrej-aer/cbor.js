// Minimal CBOR (RFC 8949) for the Godrej aer Smart Matic: just what its messages use.
// Encoding matches what the vendor app's CBOR library produces: indefinite-length maps (bf … ff)
// and arrays (9f … ff), text keys, shortest-form integers, booleans and byte strings.
// Some fields must be sent as full 8-byte unsigned integers (see U64), whatever their value.

/** Wrap a number to force the 8-byte form (major type 0, additional info 27 = 0x1b). */
export class U64 { constructor(v) { this.v = v; } }
export const u64 = v => new U64(v);

/** Thrown by decode() when the buffer ends mid-item (more notification chunks to come). */
export class Incomplete extends Error { constructor() { super('incomplete CBOR'); this.name = 'Incomplete'; } }

function head(out, major, n) {
  const m = major << 5;
  if (n < 24) out.push(m | n);
  else if (n < 0x100) out.push(m | 24, n);
  else if (n < 0x10000) out.push(m | 25, n >> 8, n & 255);
  else if (n < 0x100000000) out.push(m | 26, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
  else pushU64(out, m, n);
}

function pushU64(out, m, n) {
  const big = BigInt(Math.trunc(n));
  out.push(m | 27);
  for (let s = 56n; s >= 0n; s -= 8n) out.push(Number((big >> s) & 255n));
}

function enc(out, v) {
  if (v instanceof U64) { pushU64(out, 0, v.v); return; }
  if (v === false) { out.push(0xf4); return; }
  if (v === true) { out.push(0xf5); return; }
  if (v === null || v === undefined) { out.push(0xf6); return; }
  if (typeof v === 'number') {
    if (!Number.isInteger(v)) throw new Error(`CBOR: only integers supported (${v})`);
    if (v >= 0) head(out, 0, v); else head(out, 1, -1 - v);
    return;
  }
  if (typeof v === 'string') {
    const b = new TextEncoder().encode(v);
    head(out, 3, b.length); out.push(...b);
    return;
  }
  if (v instanceof Uint8Array) { head(out, 2, v.length); out.push(...v); return; }
  if (Array.isArray(v)) { out.push(0x9f); for (const x of v) enc(out, x); out.push(0xff); return; }
  if (typeof v === 'object') {
    out.push(0xbf);
    for (const [k, x] of Object.entries(v)) { enc(out, k); enc(out, x); }
    out.push(0xff);
    return;
  }
  throw new Error(`CBOR: cannot encode ${typeof v}`);
}

/** Encode an object (key order is kept) to bytes. */
export function encode(value) {
  const out = [];
  enc(out, value);
  return new Uint8Array(out);
}

/** Decode one item from the start of bytes. Returns { value, length }. Throws Incomplete. */
export function decode(bytes) {
  let i = 0;
  const need = n => { if (i + n > bytes.length) throw new Incomplete(); };
  const byte = () => { need(1); return bytes[i++]; };
  const arg = info => {
    if (info < 24) return info;
    const len = { 24: 1, 25: 2, 26: 4, 27: 8 }[info];
    if (!len) throw new Error(`CBOR: unsupported additional info ${info}`);
    need(len);
    let n = 0;
    for (let k = 0; k < len; k++) n = n * 256 + bytes[i++];   // exact up to 2^53, enough here
    return n;
  };
  const item = () => {
    const b = byte(), major = b >> 5, info = b & 31;
    if (b === 0xff) throw new Error('CBOR: unexpected break');
    switch (major) {
      case 0: return arg(info);
      case 1: return -1 - arg(info);
      case 2: case 3: {
        if (info === 31) throw new Error('CBOR: indefinite strings not supported');
        const n = arg(info); need(n);
        const raw = bytes.slice(i, i + n); i += n;
        return major === 2 ? raw : new TextDecoder().decode(raw);
      }
      case 4: {
        const a = [];
        if (info === 31) { while (peek() !== 0xff) a.push(item()); i++; }
        else for (let n = arg(info); n > 0; n--) a.push(item());
        return a;
      }
      case 5: {
        const o = {};
        if (info === 31) { while (peek() !== 0xff) { const k = item(); o[k] = item(); } i++; }
        else for (let n = arg(info); n > 0; n--) { const k = item(); o[k] = item(); }
        return o;
      }
      case 6: arg(info); return item();          // tag: ignore, keep the content
      case 7:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22 || info === 23) return null;
        throw new Error(`CBOR: unsupported simple/float ${info}`);
    }
    return undefined;
  };
  const peek = () => { need(1); return bytes[i]; };
  const value = item();
  return { value, length: i };
}
