/**
 * BIP-340 Schnorr signatures over secp256k1: what Nostr relays require on every message. Used ONLY with throw-away keys made for one session, to be allowed to post; nothing
 * is protected by them (the introductions are encrypted separately), so this is not written to resist timing attacks. Do not use it for keys that matter.
 * @internal
 */
const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G: Point = [0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n, 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n];
type Point = [bigint, bigint] | null;

const mod = (a: bigint, m = P) => ((a % m) + m) % m;
function inverse(a: bigint, m = P): bigint {
  let [r0, r1, s0, s1] = [mod(a, m), m, 1n, 0n];
  while (r1) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [s0, s1] = [s1, s0 - q * s1]; }
  return mod(s0, m);
}
function add(a: Point, b: Point): Point {
  if (!a) return b;
  if (!b) return a;
  if (a[0] === b[0] && a[1] !== b[1]) return null;
  const l = a[0] === b[0] ? mod(3n * a[0] * a[0] * inverse(2n * a[1])) : mod((b[1] - a[1]) * inverse(b[0] - a[0]));
  const x = mod(l * l - a[0] - b[0]);
  return [x, mod(l * (a[0] - x) - a[1])];
}
function multiply(k: bigint, p: Point = G): Point {
  let out: Point = null;
  for (let q = p; k; k >>= 1n, q = add(q, q)) if (k & 1n) out = add(out, q);
  return out;
}

export const hex = (b: Uint8Array) => Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');
export const unhex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));
const num = (b: Uint8Array) => BigInt('0x' + hex(b));
const bytes = (n: bigint) => unhex(n.toString(16).padStart(64, '0'));
export const sha256 = async (b: Uint8Array | string) => new Uint8Array(await crypto.subtle.digest('SHA-256', (typeof b === 'string' ? new TextEncoder().encode(b) : b) as BufferSource));
async function tagged(tag: string, ...parts: Uint8Array[]): Promise<Uint8Array> {
  const t = await sha256(tag);
  return sha256(Uint8Array.from([...t, ...t, ...parts.flatMap((p) => [...p])]));
}

export function publicKey(secret: Uint8Array): Uint8Array { return bytes(multiply(num(secret))![0]); }

export async function sign(message: Uint8Array, secret: Uint8Array, aux = crypto.getRandomValues(new Uint8Array(32))): Promise<Uint8Array> {
  const d0 = num(secret);
  if (d0 <= 0n || d0 >= N) throw new Error('schnorr: bad key');
  const point = multiply(d0)!;
  const d = point[1] & 1n ? N - d0 : d0;
  const pub = bytes(point[0]);
  const a = await tagged('BIP0340/aux', aux);
  const t = bytes(d).map((v, i) => v ^ a[i]);
  const k0 = num(await tagged('BIP0340/nonce', t, pub, message)) % N;
  const r = multiply(k0)!;
  const k = r[1] & 1n ? N - k0 : k0;
  const e = num(await tagged('BIP0340/challenge', bytes(r[0]), pub, message)) % N;
  return Uint8Array.from([...bytes(r[0]), ...bytes(mod(k + e * d, N))]);
}
