import { InstancedMesh, type Scene } from './sceneMesh';
import { planeGeometry } from './geometry';
import { Material, Texture } from './material';
import { fbm, hash2, rng } from '../foliage/noise';
import { qaxis, qfromto, qmul, type Q, type V3 } from '../physics/articulated';

/**
 * Marks on surfaces: bullet holes, scorch marks, blood and mud splats, projected onto what a ray hit. Each kind is ONE instanced draw (up to `max` marks of that kind, the oldest is replaced
 * first), the textures are generated in code, nothing needs a file.
 *
 * ```ts
 * const decals = new Decals(engine.device, engine.scene);
 * const hit = world.cast(eye, dir, 200);                    // WorldQuery
 * if (hit) decals.add('bullet', hit.point, hit.normal);     // a hole, 0.3 cells wide, turned randomly
 * decals.add('blood', hit.point, hit.normal, { size: 0.9 });
 * engine.onFrame((dt) => decals.update(dt));                // only needed for marks with a `life`
 * ```
 * A mark is a flat quad lifted 0.04 cells off the surface, so it suits walls, floors and gentle terrain; it does not bend round corners or wrap a curved body. Marks are transparent meshes
 * (they take light and fog like the surface under them).
 * @experimental
 */
export type DecalKind = 'bullet' | 'scorch' | 'blood' | 'mud' | (string & {});

export interface DecalOptions {
  /** Width in cells (default: 0.3 bullet, 1.2 scorch, 0.8 blood, 1.0 mud). */
  size?: number;
  /** Turn about the surface normal in radians (default random). */
  rotation?: number;
  /** Seconds before it shrinks away (default: stays until replaced). */
  life?: number;
  /** Lift off the surface in cells (default 0.04; raise it for far-away or very large marks that flicker). */
  offset?: number;
}

const DEFAULT_SIZE: Record<string, number> = { bullet: 0.3, scorch: 1.2, blood: 0.8, mud: 1.0 };
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** RGBA pixels (size x size, straight alpha) of a built-in mark. Pure code, runs in Node. */
export function decalPixels(kind: DecalKind, size = 128, seed = 1): Uint8Array {
  const px = new Uint8Array(size * size * 4), R = rng(seed * 7919 + 13);
  const drops = Array.from({ length: kind === 'blood' ? 9 : 5 }, () => ({ a: R() * 6.283, d: 0.3 + R() * 0.18, r: 0.015 + R() * 0.03 }));
  const cracks = Array.from({ length: 7 }, () => ({ a: R() * 6.283, len: 0.25 + R() * 0.2 }));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x + 0.5) / size * 2 - 1, v = (y + 0.5) / size * 2 - 1, r = Math.hypot(u, v) * 0.5, ang = Math.atan2(v, u);   // r: 0 at the centre, 0.5 at the middle of an edge
    const n = fbm(u * 3 + seed, v * 3, 4, seed) - 0.5;
    let a = 0, cr = 20, cg = 20, cb = 20;
    if (kind === 'bullet') {
      const hole = 1 - smooth(0.05, 0.085 + n * 0.03, r);                       // the dark hole
      const chip = (1 - smooth(0.1, 0.2 + n * 0.12, r)) * 0.8;                  // a chipped, scuffed ring
      let crack = 0;
      for (const c of cracks) { const da = Math.abs(Math.atan2(Math.sin(ang - c.a), Math.cos(ang - c.a))); crack = Math.max(crack, (1 - smooth(0.0, 0.07, da * r * 2)) * (1 - smooth(c.len * 0.5 - 0.05, c.len * 0.5, r)) * smooth(0.06, 0.1, r)); }
      a = Math.max(hole, chip * 0.75, crack * 0.7);
      const t = hole > 0.5 ? 0.04 : 0.2 + 0.25 * (1 - chip);
      cr = cg = cb = Math.round(255 * t * (0.9 + 0.2 * n));
    } else if (kind === 'scorch') {
      a = (1 - smooth(0.12 + n * 0.25, 0.46 + n * 0.1, r)) * (0.65 + n * 0.5); cr = 18; cg = 15; cb = 13;
    } else if (kind === 'blood' || kind === 'mud') {
      const body = 1 - smooth(0.12 + n * 0.14, 0.2 + n * 0.14, r);
      let d = 0;
      for (const p of drops) { const dd = Math.hypot(u * 0.5 - Math.cos(p.a) * p.d, v * 0.5 - Math.sin(p.a) * p.d); d = Math.max(d, 1 - smooth(p.r * 0.7, p.r, dd)); }
      let streak = 0;                                                            // thin streaks out of the middle
      for (let k = 0; k < 4; k++) { const da = Math.abs(Math.atan2(Math.sin(ang - drops[k].a), Math.cos(ang - drops[k].a))); streak = Math.max(streak, (1 - smooth(0, 0.05, da * r * 2)) * (1 - smooth(0.2, 0.34 + 0.06 * k, r)) * 0.9); }
      a = Math.min(1, Math.max(body, d, streak));
      const wet = 0.65 + 0.35 * hash2(x >> 2, y >> 2, seed);
      if (kind === 'blood') { cr = Math.round(110 * wet * (1 - body * 0.35)); cg = Math.round(8 * wet); cb = Math.round(10 * wet); }
      else { cr = Math.round(70 * wet); cg = Math.round(50 * wet); cb = Math.round(30 * wet); a *= 0.92; }
    } else { a = 1 - smooth(0.3, 0.45, r); cr = cg = cb = 40; }
    const i = (y * size + x) * 4;
    px[i] = cr; px[i + 1] = cg; px[i + 2] = cb; px[i + 3] = Math.round(Math.min(1, Math.max(0, a)) * 255);
  }
  return px;
}

interface KindState { mesh: InstancedMesh; next: number; used: number; ages: Float32Array; lives: Float32Array; sizes: Float32Array; pos: Float32Array; quat: Float32Array }

export class Decals {
  private kinds = new Map<string, KindState>();
  private rand = rng(12345);
  /** Marks per kind (default 128). Set before the first `add`. */
  max: number;

  constructor(private device: GPUDevice, private scene: Scene, opts: { max?: number } = {}) { this.max = opts.max ?? 128; }

  /** Use your own picture for a kind: RGBA pixels (straight alpha), `size` x `size`. A kind you never define uses the built-in picture when it has one. */
  define(kind: DecalKind, rgba: Uint8Array | Uint8ClampedArray, size: number): this {
    const old = this.kinds.get(kind);
    if (old) { this.scene.remove(old.mesh); this.kinds.delete(kind); }
    this.kinds.set(kind, this.make(kind, Texture.fromPixels(this.device, size, size, rgba)));
    return this;
  }

  private make(kind: string, tex: Texture): KindState {
    const mat = new Material({ color: 0xffffff, map: tex, roughness: 0.95, transparent: true });
    const mesh = new InstancedMesh(planeGeometry(1, 1), mat, this.max);
    mesh.name = 'decals:' + kind; mesh.castShadow = false; mesh.visibleCount = 0;
    this.scene.add(mesh);
    return { mesh, next: 0, used: 0, ages: new Float32Array(this.max), lives: new Float32Array(this.max).fill(Infinity), sizes: new Float32Array(this.max), pos: new Float32Array(this.max * 3), quat: new Float32Array(this.max * 4) };
  }

  private kind(kind: string): KindState {
    let k = this.kinds.get(kind);
    if (!k) {
      if (!(kind in DEFAULT_SIZE)) throw new Error(`Decals: unknown kind "${kind}" (built in: ${Object.keys(DEFAULT_SIZE).join(', ')}; or define("${kind}", rgba, size))`);
      k = this.make(kind, Texture.fromPixels(this.device, 128, 128, decalPixels(kind, 128, 1 + [...kind].reduce((s, c) => s + c.charCodeAt(0), 0) % 97)));
      this.kinds.set(kind, k);
    }
    return k;
  }

  /** Put a mark on a surface: `point` and `normal` come from a ray hit (`WorldQuery.cast`, `physics.raycast`). Returns the mark's slot. */
  add(kind: DecalKind, point: V3, normal: V3, o: DecalOptions = {}): number {
    const k = this.kind(kind), i = k.next;
    k.next = (k.next + 1) % this.max; k.used = Math.min(this.max, k.used + 1);
    const n = Math.hypot(normal[0], normal[1], normal[2]) || 1, nn: V3 = [normal[0] / n, normal[1] / n, normal[2] / n];
    const off = o.offset ?? 0.04, size = o.size ?? DEFAULT_SIZE[kind] ?? 0.5;
    const q: Q = qmul(qaxis(nn, o.rotation ?? this.rand() * Math.PI * 2), qfromto([0, 1, 0], nn));
    k.pos.set([point[0] + nn[0] * off, point[1] + nn[1] * off, point[2] + nn[2] * off], i * 3); k.quat.set(q, i * 4);
    k.sizes[i] = size; k.ages[i] = 0; k.lives[i] = o.life ?? Infinity;
    k.mesh.setTRSAt(i, [k.pos[i * 3], k.pos[i * 3 + 1], k.pos[i * 3 + 2]], q, [size, 1, size]);
    k.mesh.visibleCount = k.used;
    return i;
  }

  /** Age the marks that have a `life` (they shrink away over their last second). Call once a frame if you use `life`. */
  update(dt: number): void {
    for (const k of this.kinds.values()) {
      for (let i = 0; i < k.used; i++) {
        if (k.lives[i] === Infinity) continue;
        k.ages[i] += dt;
        const left = k.lives[i] - k.ages[i], s = left <= 0 ? 0 : Math.min(1, left) * k.sizes[i];
        k.mesh.setTRSAt(i, [k.pos[i * 3], k.pos[i * 3 + 1], k.pos[i * 3 + 2]], [k.quat[i * 4], k.quat[i * 4 + 1], k.quat[i * 4 + 2], k.quat[i * 4 + 3]], [s, 1, s]);
        if (left <= 0) k.lives[i] = Infinity;      // gone (zero size) until the slot is reused
      }
    }
  }

  /** How many marks of a kind are showing (or all kinds). */
  count(kind?: string): number { let n = 0; for (const [name, k] of this.kinds) if (!kind || name === kind) n += k.used; return n; }

  /** Remove every mark. */
  clear(): void { for (const k of this.kinds.values()) { k.next = 0; k.used = 0; k.mesh.visibleCount = 0; } }

  /** Take the marks out of the scene. */
  dispose(): void { for (const k of this.kinds.values()) this.scene.remove(k.mesh); this.kinds.clear(); }
}
