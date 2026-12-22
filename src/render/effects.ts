import { Geometry, planeGeometry } from './geometry';
import { Material, Texture } from './material';
import { InstancedMesh } from './sceneMesh';
import type { Engine } from '../engine';

type V3 = [number, number, number];

/** How a particle looks: a tint, how much it glows (emissive) and how its opacity fades over its life. */
export interface EffectStyle {
  /** Surface colour (sRGB hex); smoke is lit by the sun, so it shades like a cloud. */
  color: number;
  /** Self-lit colour (sRGB hex, 0 = none) for fire, sparks and glows. */
  emissive?: number;
  emissiveIntensity?: number;
  /** Peak opacity 0..1 (default 0.8). */
  opacity?: number;
  /** Fraction of the life spent fading in (default 0.1) and fading out (default 0.6). */
  fadeIn?: number;
  fadeOut?: number;
}

export interface BurstOptions {
  /** Where the burst starts (world cells). */
  position: V3;
  /** Number of particles (default 30). */
  count?: number;
  /** Named style from `effects.styles` (default 'smoke'). */
  style?: string;
  /** Speed range in cells/s (default [2, 6]). */
  speed?: [number, number];
  /** Main direction (default up). With `spread` 1 the directions fill a sphere, with 0 they all follow it. */
  direction?: V3;
  spread?: number;
  /** Life range in seconds (default [1, 2]). */
  life?: [number, number];
  /** Size (billboard width in cells) at birth and at death (default [1, 3]). */
  size?: [number, number];
  /** Gravity in cells/s^2 (positive pulls down; negative rises like hot smoke; default 0). */
  gravity?: number;
  /** Air drag: fraction of the speed lost per second (default 1). */
  drag?: number;
  /** Random start offset radius (default 0). */
  radius?: number;
}

/** A source that keeps emitting until `stop()` (a fire, a smoke column, a spray). */
export interface Emitter {
  position: V3;
  /** Particles per second. */
  rate: number;
  active: boolean;
  stop(): void;
}

const BUCKETS = 8;

/** Rotate the +Y axis (the quad's normal) onto the unit vector d. */
function quatFromYTo(d: V3): [number, number, number, number] {
  // cross((0,1,0), d) = (d.z, 0, -d.x); the angle is acos(d.y)
  const ax = d[2], az = -d[0], s = Math.hypot(ax, az);
  if (s < 1e-6) return d[1] > 0 ? [0, 0, 0, 1] : [1, 0, 0, 0];
  const ang = Math.acos(Math.max(-1, Math.min(1, d[1]))), h = ang / 2, k = Math.sin(h) / s;
  return [ax * k, 0, az * k, Math.cos(h)];
}

/**
 * Billboard particles for fire, smoke, sparks, dust and splashes: soft round sprites that always face the camera, drawn as
 * instanced transparent meshes (so they are lit, fogged and sorted with everything else). Up to `maxParticles` live at once; a burst
 * that would overflow drops the oldest. Create one with `engine.effects` (made on first use) and call `explosion`, `smoke`, `sparks`,
 * `dust`, `splash` or `burst` for something of your own, `emit` for a continuous source.
 * @experimental
 */
export class Effects {
  /** Named looks; add your own: `effects.styles.slime = { color: 0x55cc33, opacity: 0.7 }`. */
  readonly styles: Record<string, EffectStyle> = {
    smoke: { color: 0x70747a, opacity: 0.55, fadeIn: 0.15, fadeOut: 0.7 },
    darkSmoke: { color: 0x2a2c2f, opacity: 0.6, fadeIn: 0.3, fadeOut: 0.65 },
    dust: { color: 0xb7a58a, opacity: 0.45, fadeIn: 0.1, fadeOut: 0.8 },
    fire: { color: 0x331100, emissive: 0xff7a1a, emissiveIntensity: 3, opacity: 0.85, fadeIn: 0.05, fadeOut: 0.65 },
    flash: { color: 0x221100, emissive: 0xffd27a, emissiveIntensity: 5, opacity: 0.9, fadeIn: 0.02, fadeOut: 0.5 },
    spark: { color: 0x221100, emissive: 0xffb347, emissiveIntensity: 6, opacity: 1, fadeIn: 0.01, fadeOut: 0.4 },
    water: { color: 0xcfe6f5, opacity: 0.65, fadeIn: 0.05, fadeOut: 0.5 },
  };

  private readonly cap: number;
  private n = 0;
  // structure of arrays: position, velocity, age, life, size0, size1, gravity, drag, style index
  private readonly pos: Float32Array; private readonly vel: Float32Array;
  private readonly age: Float32Array; private readonly life: Float32Array;
  private readonly s0: Float32Array; private readonly s1: Float32Array;
  private readonly grav: Float32Array; private readonly drag: Float32Array;
  private readonly styleIdx: Uint16Array;
  private readonly roll: Float32Array;
  private styleNames: string[] = [];
  private meshes = new Map<string, { mesh: InstancedMesh; used: number }[]>();
  private tex: Texture;
  private geo: Geometry;
  private emitters: { e: Emitter; opts: BurstOptions; acc: number }[] = [];
  private rng = 12345;

  constructor(private engine: Engine, opts: { maxParticles?: number } = {}) {
    this.cap = opts.maxParticles ?? 4000;
    const c = this.cap;
    this.pos = new Float32Array(c * 3); this.vel = new Float32Array(c * 3);
    this.age = new Float32Array(c); this.life = new Float32Array(c);
    this.s0 = new Float32Array(c); this.s1 = new Float32Array(c);
    this.grav = new Float32Array(c); this.drag = new Float32Array(c);
    this.styleIdx = new Uint16Array(c); this.roll = new Float32Array(c);
    // a soft round sprite: white, alpha falling off smoothly to the edge
    const N = 64, px = new Uint8Array(N * N * 4);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const d = Math.hypot((x + 0.5) / N - 0.5, (y + 0.5) / N - 0.5) * 2, t = Math.max(0, 1 - d), a = t * t * (3 - 2 * t);
      const o = (y * N + x) * 4; px[o] = px[o + 1] = px[o + 2] = 255; px[o + 3] = Math.round(a * 255);
    }
    this.tex = Texture.fromPixels(engine.device, N, N, px);
    this.geo = planeGeometry(1, 1);
    engine.onFrame((dt) => this.update(dt));
  }

  private rand() { this.rng = (this.rng * 1664525 + 1013904223) >>> 0; return this.rng / 4294967296; }
  private range(r: [number, number]) { return r[0] + (r[1] - r[0]) * this.rand(); }

  private poolFor(style: string) {
    let pool = this.meshes.get(style);
    if (pool) return pool;
    const s = this.styles[style];
    if (!s) throw new Error(`Effects: unknown style "${style}"`);
    pool = [];
    for (let b = 0; b < BUCKETS; b++) {
      const mat = new Material({
        color: s.color, roughness: 1, map: this.tex, transparent: true, opacity: Math.max(0.02, ((b + 1) / BUCKETS) * (s.opacity ?? 0.8)),
        emissive: s.emissive ?? 0, emissiveIntensity: s.emissiveIntensity ?? 1,
      });
      const mesh = new InstancedMesh(this.geo, mat, Math.min(this.cap, 1500));
      mesh.castShadow = false;
      this.engine.scene.add(mesh);
      pool.push({ mesh, used: 0 });
      for (let i = 0; i < mesh.count; i++) mesh.setTRSAt(i, [0, -1000, 0], [0, 0, 0, 1], [0, 0, 0]);
    }
    this.meshes.set(style, pool);
    return pool;
  }

  /** Spawn a burst of particles. */
  burst(o: BurstOptions): void {
    const style = o.style ?? 'smoke';
    this.poolFor(style);
    let si = this.styleNames.indexOf(style);
    if (si < 0) { si = this.styleNames.length; this.styleNames.push(style); }
    const count = o.count ?? 30, dir = o.direction ?? [0, 1, 0], spread = o.spread ?? 1;
    const dl = Math.hypot(dir[0], dir[1], dir[2]) || 1, d: V3 = [dir[0] / dl, dir[1] / dl, dir[2] / dl];
    for (let k = 0; k < count; k++) {
      if (this.n >= this.cap) this.kill(0);                           // overflow: drop the oldest slot
      const i = this.n++;
      // direction: blend the main direction with a random unit vector by `spread`
      let rx = this.rand() * 2 - 1, ry = this.rand() * 2 - 1, rz = this.rand() * 2 - 1;
      const rl = Math.hypot(rx, ry, rz) || 1; rx /= rl; ry /= rl; rz /= rl;
      let vx = d[0] * (1 - spread) + rx * spread, vy = d[1] * (1 - spread) + ry * spread, vz = d[2] * (1 - spread) + rz * spread;
      const vl = Math.hypot(vx, vy, vz) || 1; vx /= vl; vy /= vl; vz /= vl;
      const sp = this.range(o.speed ?? [2, 6]), rad = o.radius ?? 0;
      this.pos[i * 3] = o.position[0] + rx * rad * this.rand(); this.pos[i * 3 + 1] = o.position[1] + ry * rad * this.rand(); this.pos[i * 3 + 2] = o.position[2] + rz * rad * this.rand();
      this.vel[i * 3] = vx * sp; this.vel[i * 3 + 1] = vy * sp; this.vel[i * 3 + 2] = vz * sp;
      this.age[i] = 0; this.life[i] = this.range(o.life ?? [1, 2]);
      const sz = o.size ?? [1, 3]; this.s0[i] = sz[0]; this.s1[i] = sz[1];
      this.grav[i] = o.gravity ?? 0; this.drag[i] = o.drag ?? 1; this.styleIdx[i] = si; this.roll[i] = this.rand() * 6.283;
    }
  }

  private kill(i: number) {
    const l = --this.n;
    if (i === l) return;
    this.pos.copyWithin(i * 3, l * 3, l * 3 + 3); this.vel.copyWithin(i * 3, l * 3, l * 3 + 3);
    for (const a of [this.age, this.life, this.s0, this.s1, this.grav, this.drag, this.roll]) a[i] = a[l];
    this.styleIdx[i] = this.styleIdx[l];
  }

  /** A continuous source: `rate` particles per second with the given look, until `stop()`. */
  emit(position: V3, rate: number, look: Omit<BurstOptions, 'position' | 'count'>): Emitter {
    const e: Emitter = { position, rate, active: true, stop() { e.active = false; } };
    this.emitters.push({ e, opts: { ...look, position }, acc: 0 });
    return e;
  }

  // ---- presets (sizes and speeds are in cells; 1 cell = 0.5 m) ----

  /** Fireball, flash, sparks, dust and a column of smoke. `radius` is the blast radius in cells. */
  explosion(position: V3, radius = 6): void {
    const r = radius;
    this.burst({ position, style: 'flash', count: 3, speed: [0, 1], life: [0.12, 0.2], size: [r * 1.2, r * 2.4], radius: r * 0.1 });
    this.burst({ position, style: 'fire', count: Math.round(14 + r * 4), speed: [0, r * 2], life: [0.4, 0.9], size: [r * 0.5, r * 1.3], gravity: -3, drag: 2.2, radius: r * 0.25 });
    this.burst({ position, style: 'spark', count: Math.round(20 + r * 8), speed: [r * 2, r * 6], life: [0.5, 1.4], size: [0.35, 0.1], gravity: 19.6, drag: 0.4 });
    this.burst({ position, style: 'darkSmoke', count: Math.round(10 + r * 3), speed: [1, r * 0.9], life: [2, 4.5], size: [r * 0.6, r * 2.4], gravity: -2.5, drag: 1.4, radius: r * 0.4 });
    this.burst({ position: [position[0], position[1] - r * 0.2, position[2]], style: 'dust', count: Math.round(10 + r * 3), speed: [r * 0.8, r * 2.2], direction: [0, 0.15, 0], spread: 0.95, life: [1.2, 2.6], size: [r * 0.5, r * 1.8], gravity: 0, drag: 2 });
  }

  /** A puff of smoke that rises and thins out. */
  smoke(position: V3, size = 2, count = 12): void {
    this.burst({ position, style: 'smoke', count, speed: [0.3, 1.2], life: [2, 4], size: [size * 0.5, size * 2.5], gravity: -1.2, drag: 0.8, radius: size * 0.3 });
  }

  /** A shower of sparks thrown along `direction` (default up). */
  sparks(position: V3, count = 40, direction: V3 = [0, 1, 0]): void {
    this.burst({ position, style: 'spark', count, direction, spread: 0.55, speed: [4, 14], life: [0.4, 1.1], size: [0.3, 0.08], gravity: 19.6, drag: 0.3 });
  }

  /** A low cloud of dust kicked up from the ground. */
  dust(position: V3, radius = 3): void {
    this.burst({ position, style: 'dust', count: Math.round(8 + radius * 4), speed: [radius * 0.3, radius * 1.2], direction: [0, 0.2, 0], spread: 0.9, life: [1, 2.2], size: [radius * 0.4, radius * 1.4], drag: 2, radius: radius * 0.3 });
  }

  /** Droplets thrown up from a water surface. */
  splash(position: V3, size = 2): void {
    this.burst({ position, style: 'water', count: Math.round(14 + size * 8), direction: [0, 1, 0], spread: 0.45, speed: [size * 2, size * 6], life: [0.6, 1.3], size: [size * 0.35, size * 0.15], gravity: 19.6, drag: 0.2 });
  }

  /** A burning fire with a smoke trail until you `stop()` it. */
  fire(position: V3, size = 2): Emitter {
    const flames = this.emit(position, 30 * size, { style: 'fire', speed: [0.5, 1.5], life: [0.4, 0.9], size: [size * 0.9, size * 0.25], gravity: -4, drag: 1, radius: size * 0.3, spread: 0.25 });
    const smoke = this.emit([position[0], position[1] + size * 0.6, position[2]], 8 * size, { style: 'darkSmoke', speed: [0.6, 1.5], life: [2, 3.5], size: [size * 0.6, size * 2.6], gravity: -2, drag: 0.6, radius: size * 0.3, spread: 0.2 });
    const stop = flames.stop;
    flames.stop = () => { stop(); smoke.stop(); };
    return flames;
  }

  /** Number of live particles. */
  get count(): number { return this.n; }

  /** Remove every particle and emitter. */
  clear() { this.n = 0; this.emitters = []; }

  /** Advance and draw (called by the engine every frame). */
  update(dt: number): void {
    dt = Math.min(dt, 0.05);
    // emitters
    for (const em of this.emitters) {
      if (!em.e.active) continue;
      em.acc += em.e.rate * dt;
      const k = Math.floor(em.acc);
      if (k > 0) { em.acc -= k; em.opts.position = em.e.position; this.burst({ ...em.opts, count: k }); }
    }
    this.emitters = this.emitters.filter((m) => m.e.active);
    if (this.meshes.size === 0 && this.n === 0) return;
    for (const pool of this.meshes.values()) for (const p of pool) p.used = 0;
    // camera for billboards
    const w = this.engine.canvas.clientWidth, h = Math.max(1, this.engine.canvas.clientHeight);
    const eye = this.engine.camera.matrices(w / h).eye;
    for (let i = 0; i < this.n; i++) {
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) { this.kill(i); i--; continue; }
      const damp = Math.max(0, 1 - this.drag[i] * dt);
      this.vel[i * 3] *= damp; this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * damp - this.grav[i] * dt; this.vel[i * 3 + 2] *= damp;
      for (let a = 0; a < 3; a++) this.pos[i * 3 + a] += this.vel[i * 3 + a] * dt;
      if (this.pos[i * 3 + 1] < 0.05 && this.grav[i] > 0) { this.pos[i * 3 + 1] = 0.05; this.vel[i * 3 + 1] *= -0.3; }   // sparks and droplets bounce on the ground plane
    }
    for (let i = 0; i < this.n; i++) {
      const name = this.styleNames[this.styleIdx[i]], st = this.styles[name], pool = this.meshes.get(name)!;
      const t = this.age[i] / this.life[i], fin = st.fadeIn ?? 0.1, fout = st.fadeOut ?? 0.6;
      const a = Math.min(1, t / Math.max(1e-3, fin)) * Math.min(1, (1 - t) / Math.max(1e-3, fout));
      const b = Math.min(BUCKETS - 1, Math.max(0, Math.ceil(a * BUCKETS) - 1));
      const slot = pool[b];
      if (slot.used >= slot.mesh.count) continue;
      const px = this.pos[i * 3], py = this.pos[i * 3 + 1], pz = this.pos[i * 3 + 2];
      let dx = eye[0] - px, dy = eye[1] - py, dz = eye[2] - pz; const dl = Math.hypot(dx, dy, dz) || 1; dx /= dl; dy /= dl; dz /= dl;
      const q = quatFromYTo([dx, dy, dz]), s = this.s0[i] + (this.s1[i] - this.s0[i]) * t;
      slot.mesh.setTRSAt(slot.used++, [px, py, pz], q, [s, s, s]);
    }
    for (const pool of this.meshes.values()) for (const p of pool) {
      // hide instances that were drawn last frame but not this one
      const prev = (p as { prev?: number }).prev ?? 0;
      for (let k = p.used; k < prev; k++) p.mesh.setTRSAt(k, [0, -1000, 0], [0, 0, 0, 1], [0, 0, 0]);
      (p as { prev?: number }).prev = p.used;
      p.mesh.dirty = true;
    }
  }
}
