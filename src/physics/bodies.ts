/**
 * Rigid-body physics for ordinary objects (CPU): boxes, spheres and capsules that collide, stack, slide, roll, sleep and bounce on a
 * ground plane or a heightfield `Terrain`, driven into your `Mesh`es. This is the "normal game physics" half of the engine; the GPU
 * particle world (voxels, water, grains, destruction) and the crowds are separate systems that share the same units (1 cell = 0.5 m).
 *
 * ```ts
 * const physics = engine.enablePhysics();                      // fixed-step world, stepped by the engine
 * const crate = new Mesh(boxGeometry(2, 2, 2), new Material({ color: 0xaa7744 })); crate.position = [10, 8, 10];
 * engine.scene.add(crate);
 * physics.addMesh(crate, { mass: 5 });                          // shape from the mesh's bounds; the mesh follows the body
 * ```
 * Solver: sequential impulses with warm starting (Coulomb friction, restitution, Baumgarte push-out), 2 sub-steps x 8 iterations per
 * 1/60 s step, contact manifolds from SAT + clipping for boxes. @experimental
 */
import type { Mesh } from '../render/sceneMesh';
import type { Terrain } from '../render/terrain';
import { meshCollider } from './meshCollider';

type V3 = [number, number, number];
type Q = [number, number, number, number];

/** A single primitive collision shape. */
export type SimpleShape =
  | { type: 'sphere'; radius: number }
  | { type: 'box'; half: V3 }
  /** A capsule along the body's local Y: a cylinder of half length `halfHeight` with a hemisphere of `radius` on each end. */
  | { type: 'capsule'; radius: number; halfHeight: number };

/** One part of a compound shape: a primitive at an offset and rotation relative to the body origin. */
export interface CompoundChild { shape: SimpleShape; position?: V3; quaternion?: Q }

export type ShapeDef =
  | SimpleShape
  /**
   * Several primitives welded into one body (an L-shaped wall, a chair, a car body). The mass is split by volume, the centre of mass and
   * the inertia tensor are computed for you, and the body origin stays where you placed the children (`comShift` is the offset of the
   * centre of mass from it).
   */
  | { type: 'compound'; children: CompoundChild[] };

/** What the collision routines read: a primitive shape and its world pose. Bodies' colliders and character proxies both have it. */
export interface ShapeView { shape: SimpleShape; position: V3; axes: [V3, V3, V3]; aabbMin: V3; aabbMax: V3 }

export interface BodyOptions {
  shape: ShapeDef;
  /** Mass in arbitrary units; 0 (default) makes a static body that never moves. */
  mass?: number;
  position?: V3;
  quaternion?: Q;
  velocity?: V3;
  angularVelocity?: V3;
  /** Coulomb friction coefficient (default 0.6; a contact uses the geometric mean of the two bodies). */
  friction?: number;
  /** Bounciness 0..1 (default 0.1; a contact uses the larger of the two). */
  restitution?: number;
  linearDamping?: number;
  angularDamping?: number;
  /** A body you move yourself (`moveTo`) that pushes dynamic bodies but is never pushed: elevators, doors, platforms. */
  kinematic?: boolean;
  /** Bodies may fall asleep when they rest (default true). */
  canSleep?: boolean;
  /** Water, sand and debris of the GPU world collide with this body (approximated by up to a few spheres per shape; at most 16 spheres in total across all bodies). Default false. */
  pushParticles?: boolean;
  /** Collision filtering: a body collides with another when `(a.group & b.mask) && (b.group & a.mask)` (defaults: group 1, mask all). */
  group?: number;
  mask?: number;
  /** The mesh to drive (position and quaternion are written every step). `addMesh` sets this. */
  mesh?: Mesh;
  /** Offset of the shape centre from the mesh origin, in the mesh's local space (for meshes whose geometry is not centred). */
  meshOffset?: V3;
  /** Anything you want to find again in a collision callback or ray hit. */
  userData?: unknown;
  /** Continuous collision for fast spheres: a sphere that would cross a static body within one step is stopped at its surface instead of tunnelling (default true for spheres). */
  ccd?: boolean;
}

export interface RayBodyHit { body: RigidBody; distance: number; point: V3; normal: V3 }

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const norm = (a: V3): V3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const qconjq = (q: Q): Q => [-q[0], -q[1], -q[2], q[3]];
const qmulq = (a: Q, b: Q): Q => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qrotv = (q: Q, v: V3): V3 => {
  const tx = 2 * (q[1] * v[2] - q[2] * v[1]), ty = 2 * (q[2] * v[0] - q[0] * v[2]), tz = 2 * (q[0] * v[1] - q[1] * v[0]);
  return [v[0] + q[3] * tx + q[1] * tz - q[2] * ty, v[1] + q[3] * ty + q[2] * tx - q[0] * tz, v[2] + q[3] * tz + q[0] * ty - q[1] * tx];
};

let nextId = 1;
let nextColliderId = 1;

function shapeExtent(s: SimpleShape, a: [V3, V3, V3]): V3 {
  if (s.type === 'sphere') return [s.radius, s.radius, s.radius];
  if (s.type === 'box') return [0, 1, 2].map((k) => Math.abs(a[0][k]) * s.half[0] + Math.abs(a[1][k]) * s.half[1] + Math.abs(a[2][k]) * s.half[2]) as V3;
  return [0, 1, 2].map((k) => Math.abs(a[1][k]) * s.halfHeight + s.radius) as V3;
}

function shapeVolume(s: SimpleShape): number {
  if (s.type === 'sphere') return (4 / 3) * Math.PI * s.radius ** 3;
  if (s.type === 'box') return 8 * s.half[0] * s.half[1] * s.half[2];
  return Math.PI * s.radius * s.radius * 2 * s.halfHeight + (4 / 3) * Math.PI * s.radius ** 3;
}

function invert3(m: number[]): number[] {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-18) return [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const s = 1 / det;
  return [A * s, -(b * i - c * h) * s, (b * f - c * e) * s, B * s, (a * i - c * g) * s, -(a * f - c * d) * s, C * s, -(a * h - b * g) * s, (a * e - b * d) * s];
}

/** A primitive of a body with its own world pose (a plain body has exactly one, at its origin). */
export class Collider implements ShapeView {
  readonly id = nextColliderId++;
  position: V3 = [0, 0, 0];
  axes: [V3, V3, V3] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  aabbMin: V3 = [0, 0, 0];
  aabbMax: V3 = [0, 0, 0];
  constructor(readonly owner: RigidBody, readonly shape: SimpleShape, public localPos: V3, readonly localQuat: Q) {}
  /** Recompute the world pose and bounds from the owner's. */
  update() {
    const o = this.owner;
    const q = qmulq(o.quaternion, this.localQuat);
    this.axes = [qrotv(q, [1, 0, 0]), qrotv(q, [0, 1, 0]), qrotv(q, [0, 0, 1])];
    const off = qrotv(o.quaternion, this.localPos);
    this.position = [o.position[0] + off[0], o.position[1] + off[1], o.position[2] + off[2]];
    const e = shapeExtent(this.shape, this.axes);
    for (let k = 0; k < 3; k++) { this.aabbMin[k] = this.position[k] - e[k]; this.aabbMax[k] = this.position[k] + e[k]; }
  }
}

/** One simulated object. Create with `PhysicsWorld.addBody` / `addMesh`. */
export class RigidBody {
  readonly id = nextId++;
  readonly shape: ShapeDef;
  position: V3;
  quaternion: Q;
  velocity: V3;
  angularVelocity: V3;
  readonly invMass: number;
  /** Inverse inertia tensor in the body's local frame (row-major 3x3, about the centre of mass). */
  readonly invIL: number[];
  /** The collision primitives (one for a simple shape, one per child of a compound). */
  readonly colliders: Collider[] = [];
  /** For compound shapes: where the centre of mass is relative to the body origin you gave (the body position IS the centre of mass). */
  readonly comShift: V3 = [0, 0, 0];
  friction: number;
  restitution: number;
  linearDamping: number;
  angularDamping: number;
  readonly kinematic: boolean;
  canSleep: boolean;
  pushParticles: boolean;
  group: number;
  mask: number;
  /** Continuous collision against static bodies (spheres only). */
  ccd: boolean;
  mesh: Mesh | null;
  meshOffset: V3;
  userData: unknown;
  sleeping = false;
  sleepTime = 0;
  force: V3 = [0, 0, 0];
  torque: V3 = [0, 0, 0];
  /** World axes of the body (columns of its rotation), refreshed every step. */
  axes: [V3, V3, V3] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  /** World inverse inertia tensor, row-major 3x3, refreshed with the axes. */
  iw: number[] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  aabbMin: V3 = [0, 0, 0];
  aabbMax: V3 = [0, 0, 0];
  private targetPos: V3 | null = null;
  private targetQuat: Q | null = null;

  constructor(o: BodyOptions) {
    this.shape = o.shape;
    this.position = [...(o.position ?? [0, 0, 0])] as V3;
    this.quaternion = [...(o.quaternion ?? [0, 0, 0, 1])] as Q;
    this.meshOffset = o.meshOffset ?? [0, 0, 0];
    this.velocity = [...(o.velocity ?? [0, 0, 0])] as V3;
    this.angularVelocity = [...(o.angularVelocity ?? [0, 0, 0])] as V3;
    this.kinematic = !!o.kinematic;
    const m = this.kinematic ? 0 : o.mass ?? 0;
    this.invMass = m > 0 ? 1 / m : 0;
    if (o.shape.type === 'compound') {
      const mp = RigidBody.compoundProps(o.shape.children, m > 0 ? m : 1);
      this.invIL = m > 0 ? invert3(mp.inertia) : [0, 0, 0, 0, 0, 0, 0, 0, 0];
      this.comShift = mp.com;
      for (const ch of o.shape.children) {
        const p = ch.position ?? [0, 0, 0];
        this.colliders.push(new Collider(this, ch.shape, [p[0] - mp.com[0], p[1] - mp.com[1], p[2] - mp.com[2]], ch.quaternion ?? [0, 0, 0, 1]));
      }
      // the body position is the centre of mass: move it from the origin the caller meant, and tell the mesh about it
      const off = qrotv(this.quaternion, mp.com);
      this.position = [this.position[0] + off[0], this.position[1] + off[1], this.position[2] + off[2]];
      this.meshOffset = [this.meshOffset[0] - mp.com[0], this.meshOffset[1] - mp.com[1], this.meshOffset[2] - mp.com[2]];
    } else {
      const d = m > 0 ? RigidBody.inertia(o.shape, m) : [0, 0, 0];
      this.invIL = [d[0] ? 1 / d[0] : 0, 0, 0, 0, d[1] ? 1 / d[1] : 0, 0, 0, 0, d[2] ? 1 / d[2] : 0];
      this.colliders.push(new Collider(this, o.shape, [0, 0, 0], [0, 0, 0, 1]));
    }
    this.friction = o.friction ?? 0.6;
    this.restitution = o.restitution ?? 0.1;
    this.linearDamping = o.linearDamping ?? 0.0005;
    this.angularDamping = o.angularDamping ?? 0.01;
    this.canSleep = o.canSleep ?? true;
    this.pushParticles = o.pushParticles ?? false;
    this.group = o.group ?? 1;
    this.mask = o.mask ?? 0xffff;
    this.mesh = o.mesh ?? null;
    this.userData = o.userData;
    this.ccd = o.ccd ?? o.shape.type === 'sphere';
    this.refresh();
  }

  /** Mass distribution of a compound: centre of mass and the 3x3 inertia tensor about it (children split `mass` by volume). */
  private static compoundProps(children: CompoundChild[], mass: number): { com: V3; inertia: number[] } {
    const vol = children.map((c) => shapeVolume(c.shape)), tv = vol.reduce((a, b) => a + b, 0) || 1;
    const ms = vol.map((v) => (mass * v) / tv);
    const com: V3 = [0, 0, 0];
    children.forEach((c, i) => { const p = c.position ?? [0, 0, 0]; for (let k = 0; k < 3; k++) com[k] += (p[k] * ms[i]) / mass; });
    const I = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    children.forEach((c, i) => {
      const p = c.position ?? [0, 0, 0], d: V3 = [p[0] - com[0], p[1] - com[1], p[2] - com[2]];
      const diag = RigidBody.inertia(c.shape, ms[i]);
      const q = c.quaternion ?? [0, 0, 0, 1];
      const ax = [qrotv(q, [1, 0, 0]), qrotv(q, [0, 1, 0]), qrotv(q, [0, 0, 1])];
      const d2 = dot(d, d);
      for (let r = 0; r < 3; r++) for (let cc = 0; cc < 3; cc++) {
        I[r * 3 + cc] += diag[0] * ax[0][r] * ax[0][cc] + diag[1] * ax[1][r] * ax[1][cc] + diag[2] * ax[2][r] * ax[2][cc] + ms[i] * ((r === cc ? d2 : 0) - d[r] * d[cc]);
      }
    });
    return { com, inertia: I };
  }

  private static inertia(s: SimpleShape, m: number): V3 {
    let ix: number, iy: number, iz: number;
    if (s.type === 'sphere') { ix = iy = iz = 0.4 * m * s.radius * s.radius; }
    else if (s.type === 'box') {
      const [hx, hy, hz] = s.half;
      ix = (m / 3) * (hy * hy + hz * hz); iy = (m / 3) * (hx * hx + hz * hz); iz = (m / 3) * (hx * hx + hy * hy);
    } else {                                                           // capsule as the box that bounds it (close enough, a bit stiff)
      const hy = s.halfHeight + s.radius, r = s.radius;
      ix = iz = (m / 3) * (hy * hy + r * r) * 0.8; iy = 0.5 * m * r * r;
    }
    return [ix, iy, iz];
  }

  /** True for bodies that never move. */
  get isStatic(): boolean { return this.invMass === 0 && !this.kinematic; }

  /** World-space inverse inertia times a vector. */
  invIw(v: V3): V3 {
    const m = this.iw;
    return [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
  }

  /** Recompute the world axes and bounding box from position and orientation. */
  refresh() {
    const q = this.quaternion;
    this.axes = [qrotv(q, [1, 0, 0]), qrotv(q, [0, 1, 0]), qrotv(q, [0, 0, 1])];
    const a = this.axes, il = this.invIL, m = this.iw;
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { const v = il[i * 3 + j]; if (v !== 0) s += v * a[i][r] * a[j][c]; }
      m[r * 3 + c] = s;
    }
    for (let k = 0; k < 3; k++) { this.aabbMin[k] = Infinity; this.aabbMax[k] = -Infinity; }
    for (const c of this.colliders) {
      c.update();
      for (let k = 0; k < 3; k++) { if (c.aabbMin[k] < this.aabbMin[k]) this.aabbMin[k] = c.aabbMin[k]; if (c.aabbMax[k] > this.aabbMax[k]) this.aabbMax[k] = c.aabbMax[k]; }
    }
  }

  /** Volume of the body's shapes in cells^3 (used for buoyancy). */
  volume(): number {
    let v = 0;
    for (const c of this.colliders) {
      const s = c.shape;
      if (s.type === 'box') v += 8 * s.half[0] * s.half[1] * s.half[2];
      else if (s.type === 'sphere') v += (4 / 3) * Math.PI * s.radius ** 3;
      else v += Math.PI * s.radius ** 2 * 2 * s.halfHeight + (4 / 3) * Math.PI * s.radius ** 3;
    }
    return v;
  }

  /** Wake the body up. */
  wake() { this.sleeping = false; this.sleepTime = 0; }

  /** Add an instantaneous change of momentum at a world point (default: the centre of mass). */
  applyImpulse(impulse: V3, point?: V3) {
    if (this.invMass === 0) return;
    this.wake();
    this.velocity = add(this.velocity, mul(impulse, this.invMass));
    if (point) this.angularVelocity = add(this.angularVelocity, this.invIw(cross(sub(point, this.position), impulse)));
  }

  /** Add a force (kept until the next step) at a world point (default: the centre of mass). */
  applyForce(f: V3, point?: V3) {
    if (this.invMass === 0) return;
    this.wake();
    this.force = add(this.force, f);
    if (point) this.torque = add(this.torque, cross(sub(point, this.position), f));
  }

  /** Teleport (resets velocities). */
  setTransform(position: V3, quaternion?: Q) {
    this.position = [...position] as V3;
    if (quaternion) this.quaternion = [...quaternion] as Q;
    this.velocity = [0, 0, 0]; this.angularVelocity = [0, 0, 0];
    this.wake();
    this.refresh();
  }

  /** Kinematic bodies: glide to a pose over the next step (the speed that implies pushes other bodies). */
  moveTo(position: V3, quaternion?: Q) { this.targetPos = [...position] as V3; this.targetQuat = quaternion ? ([...quaternion] as Q) : null; }

  /** @internal */
  consumeTarget(dt: number) {
    if (!this.kinematic || !this.targetPos) return;
    this.velocity = mul(sub(this.targetPos, this.position), 1 / dt);
    if (this.targetQuat) {
      const dq = qmulq(this.targetQuat, [-this.quaternion[0], -this.quaternion[1], -this.quaternion[2], this.quaternion[3]]);
      const s = dq[3] < 0 ? -1 : 1, ang = 2 * Math.acos(Math.min(1, Math.abs(dq[3]))), sn = Math.sqrt(Math.max(1e-12, 1 - dq[3] * dq[3]));
      this.angularVelocity = mul([dq[0] * s / sn, dq[1] * s / sn, dq[2] * s / sn], ang / dt);
    }
    this.targetPos = null; this.targetQuat = null;
  }
}

interface Contact {
  a: RigidBody; b: RigidBody;
  p: V3; n: V3; depth: number;
  rA: V3; rB: V3; t1: V3; t2: V3;
  mn: number; m1: number; m2: number;
  bias: number; target: number; mu: number;
  jn: number; j1: number; j2: number;
  key: number;
}
/** `lift` (box top edges only): how far straight up along `liftDir` the sphere must move to clear the edge; a character rides over ledges with it. */
type RawContact = { p: V3; n: V3; depth: number; lift?: number; liftDir?: V3 };

/** Anything that can supply the ground: a flat plane or a heightfield. */
export interface GroundSurface { height(x: number, z: number): number; normal(x: number, z: number): V3 }

/** A static, infinitely heavy stand-in for the ground in contacts. */
const GROUND_BODY = new RigidBody({ shape: { type: 'box', half: [1, 1, 1] }, mass: 0 });

export class PhysicsWorld {
  /** Gravity in cells / s^2 (9.81 m/s^2 = 19.62 cells/s^2). */
  gravity: V3 = [0, -19.62, 0];
  /** The ground: a plane at `groundY` (default 0), or a terrain via `setTerrain`. null = no ground (bodies fall forever). */
  ground: GroundSurface | null = null;
  bodies: RigidBody[] = [];
  /** Sub-steps per fixed step (default 2) and solver iterations per sub-step (default 8). */
  substeps = 2;
  iterations = 8;
  /** Fixed step length in seconds (default 1/60). */
  fixedDt = 1 / 60;
  /** Body sleeps after this many seconds of rest (default 0.6). */
  sleepDelay = 0.6;
  /** Called for every new contact pair (not every frame): `(a, b, point, impulseEstimate)`. */
  onContact: ((a: RigidBody, b: RigidBody, point: V3, speed: number) => void) | null = null;
  /** Statistics of the last step. */
  stats = { bodies: 0, awake: 0, contacts: 0, pairs: 0, ms: 0 };
  private joints: Joint[] = [];
  private acc = 0;
  private contacts: Contact[] = [];
  private colliders: Collider[] = [];
  private collidersDirty = true;
  private cache = new Map<number, { p: V3; jn: number; j1: number; j2: number }[]>();
  private seenPairs = new Set<number>();
  private lastPairs = new Set<number>();

  constructor(opts: { groundY?: number } = {}) {
    const gy = opts.groundY ?? 0;
    this.ground = { height: () => gy, normal: () => [0, 1, 0] };
  }

  /** Collide with a heightfield terrain instead of the flat plane (null restores the plane at y = 0). `engine.useTerrain` calls this for you. */
  setTerrain(t: Terrain | null) {
    this.ground = t ? { height: (x, z) => t.heightAt(x, z), normal: (x, z) => t.normalAt(x, z) } : { height: () => 0, normal: () => [0, 1, 0] };
    for (const b of this.bodies) b.wake();
  }

  addBody(o: BodyOptions): RigidBody {
    const b = new RigidBody(o);
    this.bodies.push(b);
    this.collidersDirty = true;
    return b;
  }

  /**
   * Make a physics body for a mesh: the shape comes from the geometry's bounding box and the mesh's scale (`box` by default, or
   * `'sphere'` / `'capsule'`, or `'mesh'` to follow the real, even concave, shape with a compound of boxes: see `meshCollider`), the body starts at the mesh's pose and drives it afterwards.
   */
  addMesh(mesh: Mesh, o: Partial<Omit<BodyOptions, 'shape'>> & { shape?: 'box' | 'sphere' | 'capsule' | 'mesh' | ShapeDef; meshResolution?: number } = {}): RigidBody {
    mesh.updateWorldMatrix();
    const { min, max } = mesh.geometry.bounds();
    const sc = mesh.scale, half: V3 = [(max[0] - min[0]) / 2 * sc[0], (max[1] - min[1]) / 2 * sc[1], (max[2] - min[2]) / 2 * sc[2]];
    const centre: V3 = [(min[0] + max[0]) / 2 * sc[0], (min[1] + max[1]) / 2 * sc[1], (min[2] + max[2]) / 2 * sc[2]];
    let shape: ShapeDef;
    if (o.shape && typeof o.shape === 'object') shape = o.shape;
    else if (o.shape === 'mesh') shape = meshCollider(mesh.geometry, { scale: mesh.scale, resolution: o.meshResolution }).shape;   // any mesh, convex or concave: voxelized into a few boxes
    else if (o.shape === 'sphere') shape = { type: 'sphere', radius: Math.max(half[0], half[1], half[2]) };
    else if (o.shape === 'capsule') { const r = Math.max(half[0], half[2]); shape = { type: 'capsule', radius: r, halfHeight: Math.max(0, half[1] - r) }; }
    else shape = { type: 'box', half };
    const q = mesh.quaternion;
    const body = this.addBody({
      ...o, shape, mesh, meshOffset: o.meshOffset ?? mul(centre, -1) as V3,
      position: o.position ?? add(mesh.position, qrotv(q, centre)), quaternion: o.quaternion ?? [...q] as Q,
    });
    return body;
  }

  removeBody(b: RigidBody) {
    const i = this.bodies.indexOf(b);
    if (i >= 0) this.bodies.splice(i, 1);
    this.collidersDirty = true;
    this.joints = this.joints.filter((j) => j.a !== b && j.b !== b);
    for (const o of this.bodies) o.wake();
  }

  /** Connect bodies; see `BallJoint`, `HingeJoint`, `DistanceJoint`, `FixedJoint`. Pass `null` as `b` to anchor to the world. */
  addJoint<J extends Joint>(j: J): J { this.joints.push(j); j.a.wake(); j.b?.wake(); return j; }
  removeJoint(j: Joint) { this.joints = this.joints.filter((x) => x !== j); }

  /** Advance by real time `dt` using fixed steps (what `engine.enablePhysics` calls every frame). */
  update(dt: number) {
    this.acc += Math.min(dt, 0.1);
    let n = 0;
    // take the time first: a step can re-enter update (a contact callback that steps the engine), which must not leave the accumulator negative
    while (this.acc >= this.fixedDt && n < 4) { this.acc -= this.fixedDt; this.step(this.fixedDt); n++; }
    if (this.acc < 0) this.acc = 0;
    if (this.acc > this.fixedDt * 4) this.acc = 0;
  }

  /**
   * Where the water surface is above (x, z), or null for none: set by the engine from the GPU world's water (`WaterField`), or by hand
   * for a flat sea (`() => 0.5`). Bodies then float: buoyancy of `waterDensity` x gravity x submerged volume at the centre of the
   * submerged part (so they right themselves), plus drag that slows them in water.
   */
  waterLevel: ((x: number, z: number) => number | null) | null = null;
  /** Average horizontal water velocity at (x, z) in cells/s, or null: moving water then carries bodies along (quadratic drag on the relative speed). Set by the engine next to `waterLevel`. */
  waterFlow: ((x: number, z: number) => [number, number] | null) | null = null;
  /** Mass per cell^3 of the water (default 1: a 2 x 2 x 2 crate floats below mass 8). */
  waterDensity = 1;
  /** How quickly water slows a fully submerged body, per second (default 1.6). */
  waterDrag = 4;

  private applyWater() {
    const level = this.waterLevel!;
    for (const b of this.bodies) {
      if (b.invMass === 0) continue;
      const cx = (b.aabbMin[0] + b.aabbMax[0]) / 2, cz = (b.aabbMin[2] + b.aabbMax[2]) / 2;
      const lv = level(cx, cz);
      if (lv === null) continue;
      const H = Math.max(1e-3, b.aabbMax[1] - b.aabbMin[1]);
      const f = Math.max(0, Math.min(1, (lv - b.aabbMin[1]) / H));
      if (f <= 0) continue;
      const mass = 1 / b.invMass;
      b.applyForce([0, this.waterDensity * -this.gravity[1] * b.volume() * f, 0], [cx, b.aabbMin[1] + f * H * 0.5, cz]);
      const flow = this.waterFlow ? this.waterFlow(cx, cz) : null;
      if (flow) {                                                     // F = 1/2 rho Cd A |u| u, with A ~ V^(2/3) and Cd 1
        const ux = flow[0] - b.velocity[0], uz = flow[1] - b.velocity[2], sp = Math.hypot(ux, uz);
        const A = Math.pow(b.volume(), 2 / 3), F = 0.5 * this.waterDensity * A * sp * f;
        b.applyForce([ux * F, 0, uz * F], [cx, b.aabbMin[1] + f * H * 0.5, cz]);
      }
      const dragF = this.waterDrag * (0.3 + 0.7 * f);
      const fv: V3 = flow ? [flow[0], 0, flow[1]] : [0, 0, 0];
      b.force = add(b.force, mul(sub(b.velocity, fv), -dragF * mass));
      b.torque = add(b.torque, mul(b.angularVelocity, -dragF * mass * 0.3));
    }
  }

  /** One fixed step of `dt` seconds. */
  step(dt: number) {
    if (this.waterLevel) this.applyWater();
    const t0 = performance.now();
    const h = dt / this.substeps;
    for (const b of this.bodies) b.consumeTarget(dt);
    this.seenPairs = new Set();
    for (let s = 0; s < this.substeps; s++) this.substep(h, s === this.substeps - 1);
    this.updateSleeping(dt);
    // mesh sync
    for (const b of this.bodies) {
      if (!b.mesh || b.sleeping && b.invMass !== 0 && !b.kinematic) continue;
      const off = qrotv(b.quaternion, b.meshOffset);
      b.mesh.position = add(b.position, off);
      b.mesh.quaternion = [...b.quaternion] as Q;
    }
    this.lastPairs = this.seenPairs;
    this.stats = { bodies: this.bodies.length, awake: this.bodies.filter((b) => !b.sleeping && b.invMass > 0).length, contacts: this.contacts.length, pairs: this.seenPairs.size, ms: performance.now() - t0 };
  }

  /** A body is calm when it barely moves; a connected group (island: contacts and joints between dynamic bodies) sleeps together once every member has been calm for `sleepDelay`. */
  private updateSleeping(dt: number) {
    const parent = new Map<RigidBody, RigidBody>();
    const find = (x: RigidBody): RigidBody => { let r = x; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(x, r); return r; };
    for (const b of this.bodies) {
      if (b.invMass === 0) continue;
      parent.set(b, b);
      const calm = b.canSleep && dot(b.velocity, b.velocity) < 0.0225 && dot(b.angularVelocity, b.angularVelocity) < 0.09;
      if (calm) b.sleepTime += dt; else { b.sleepTime = 0; b.sleeping = false; }
    }
    const link = (a: RigidBody, b: RigidBody | null) => { if (!b || a.invMass === 0 || b.invMass === 0) return; const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
    for (const c of this.contacts) link(c.a, c.b);
    for (const j of this.joints) link(j.a, j.b);
    const minT = new Map<RigidBody, number>();
    for (const b of parent.keys()) { const r = find(b); minT.set(r, Math.min(minT.get(r) ?? Infinity, b.sleepTime)); }
    for (const b of parent.keys()) {
      if ((minT.get(find(b)) ?? 0) > this.sleepDelay) { if (!b.sleeping) { b.velocity = [0, 0, 0]; b.angularVelocity = [0, 0, 0]; } b.sleeping = true; }
      else if (b.sleeping && b.sleepTime === 0) b.sleeping = false;
    }
  }

  private substep(h: number, last: boolean) {
    const bodies = this.bodies;
    // forces -> velocities
    for (const b of bodies) {
      if (b.invMass === 0 || b.sleeping) continue;
      b.velocity = add(b.velocity, [(this.gravity[0] + b.force[0] * b.invMass) * h, (this.gravity[1] + b.force[1] * b.invMass) * h, (this.gravity[2] + b.force[2] * b.invMass) * h]);
      b.angularVelocity = add(b.angularVelocity, mul(b.invIw(b.torque), h));
      const dl = Math.max(0, 1 - b.linearDamping * h * 60 / this.substeps * this.substeps), da = Math.max(0, 1 - b.angularDamping * h * 60);
      b.velocity = mul(b.velocity, dl); b.angularVelocity = mul(b.angularVelocity, da);
    }
    if (last) for (const b of bodies) { b.force = [0, 0, 0]; b.torque = [0, 0, 0]; }
    for (const b of bodies) b.refresh();
    this.collide(h);
    for (const j of this.joints) j.prepare(h);
    this.warmStart();
    for (let it = 0; it < this.iterations; it++) {
      for (const j of this.joints) j.solve(h);
      this.solveContacts();
    }
    this.storeCache();
    // velocities -> positions
    for (const b of bodies) {
      if (b.sleeping || (b.invMass === 0 && !b.kinematic)) continue;
      b.position = add(b.position, mul(b.velocity, h * (b.ccd ? this.ccdFraction(b, h) : 1)));
      const w = b.angularVelocity;
      const dq: Q = [w[0] * h * 0.5, w[1] * h * 0.5, w[2] * h * 0.5, 0];
      const q = qmulq(dq, b.quaternion);
      const nq: Q = [b.quaternion[0] + q[0], b.quaternion[1] + q[1], b.quaternion[2] + q[2], b.quaternion[3] + q[3]];
      const l = Math.hypot(nq[0], nq[1], nq[2], nq[3]) || 1;
      b.quaternion = [nq[0] / l, nq[1] / l, nq[2] / l, nq[3] / l];
    }
  }

  /**
   * How much of this step's movement a fast sphere may make before it would pass through a static body (1 = all of it): the swept sphere
   * is a ray against the static shapes grown by the radius. It stops just inside the surface so the normal contact takes over next step.
   */
  private ccdFraction(b: RigidBody, h: number): number {
    const s = b.shape;
    if (s.type !== 'sphere' || b.sleeping) return 1;
    const disp = mul(b.velocity, h), dl = len(disp);
    if (dl < s.radius * 0.6) return 1;
    const dir = mul(disp, 1 / dl), from = b.position;
    let best = dl;
    const lo: V3 = [Math.min(from[0], from[0] + disp[0]) - s.radius, Math.min(from[1], from[1] + disp[1]) - s.radius, Math.min(from[2], from[2] + disp[2]) - s.radius];
    const hi: V3 = [Math.max(from[0], from[0] + disp[0]) + s.radius, Math.max(from[1], from[1] + disp[1]) + s.radius, Math.max(from[2], from[2] + disp[2]) + s.radius];
    for (const o of this.bodies) {
      if (o === b || o.invMass !== 0 || o.kinematic || !((b.group & o.mask) && (o.group & b.mask))) continue;
      for (const c of o.colliders) {
        if (c.aabbMax[0] < lo[0] || c.aabbMin[0] > hi[0] || c.aabbMax[1] < lo[1] || c.aabbMin[1] > hi[1] || c.aabbMax[2] < lo[2] || c.aabbMin[2] > hi[2]) continue;
        const cs = c.shape;
        const grown: ShapeView = {
          shape: cs.type === 'box' ? { type: 'box', half: [cs.half[0] + s.radius, cs.half[1] + s.radius, cs.half[2] + s.radius] } : cs.type === 'sphere' ? { type: 'sphere', radius: cs.radius + s.radius } : { type: 'capsule', radius: cs.radius + s.radius, halfHeight: cs.halfHeight },
          position: c.position, axes: c.axes, aabbMin: c.aabbMin, aabbMax: c.aabbMax,
        };
        const hit = rayBody(grown, from, dir);
        if (hit && hit.t > 0 && hit.t < best) best = hit.t;
      }
    }
    return best >= dl ? 1 : Math.min(1, (best + 0.02) / dl);
  }

  // ------------------------------------------------------------------------------------------------ narrow phase
  private collide(h: number) {
    const bodies = this.bodies;
    const contacts: Contact[] = [];
    this.contacts = contacts;
    if (this.collidersDirty) { this.colliders = bodies.flatMap((b) => b.colliders); this.collidersDirty = false; }
    const cs = this.colliders;
    const order = cs.map((_c, i) => i).sort((i, j) => cs[i].aabbMin[0] - cs[j].aabbMin[0]);
    const raw: RawContact[] = [];
    for (let oi = 0; oi < order.length; oi++) {
      const ca = cs[order[oi]], A = ca.owner;
      for (let oj = oi + 1; oj < order.length; oj++) {
        const cb = cs[order[oj]], B = cb.owner;
        if (cb.aabbMin[0] > ca.aabbMax[0]) break;
        if (A === B) continue;
        if (ca.aabbMin[1] > cb.aabbMax[1] || cb.aabbMin[1] > ca.aabbMax[1] || ca.aabbMin[2] > cb.aabbMax[2] || cb.aabbMin[2] > ca.aabbMax[2]) continue;
        if (A.invMass === 0 && B.invMass === 0) continue;
        if (!((A.group & B.mask) && (B.group & A.mask))) continue;
        if (A.sleeping && B.sleeping) continue;
        if ((A.sleeping && B.invMass === 0) || (B.sleeping && A.invMass === 0)) continue;
        raw.length = 0;
        this.pair(ca, cb, raw);
        if (!raw.length) continue;
        // an awake moving body touching a sleeping one wakes it
        if (A.sleeping && !B.sleeping && (B.invMass > 0 || dot(B.velocity, B.velocity) > 0.01)) A.wake();
        if (B.sleeping && !A.sleeping && (A.invMass > 0 || dot(A.velocity, A.velocity) > 0.01)) B.wake();
        this.addContacts(A, B, raw, contacts, h, ca.id * 262144 + cb.id);
      }
    }
    if (this.ground) {
      for (const B of bodies) {
        if (B.invMass === 0 && !B.kinematic) continue;
        if (B.sleeping) continue;
        for (const c of B.colliders) {
          raw.length = 0;
          this.groundContacts(c, raw);
          if (raw.length) this.addContacts(GROUND_BODY, B, raw, contacts, h, c.id);
        }
      }
    }
  }

  private addContacts(A: RigidBody, B: RigidBody, raw: RawContact[], out: Contact[], h: number, key: number) {
    const prev = this.cache.get(key);
    const mu = Math.sqrt(A.friction * B.friction), e = Math.max(A.restitution, B.restitution);
    this.seenPairs.add(key);
    for (const r of raw) {
      const rA = sub(r.p, A.position), rB = sub(r.p, B.position);
      const n = r.n;
      const t1 = norm(Math.abs(n[0]) > 0.7 ? cross(n, [0, 1, 0]) : cross(n, [1, 0, 0]));
      const t2 = cross(n, t1);
      const eff = (d: V3) => {
        const ca = cross(rA, d), cb = cross(rB, d);
        const ia = A.invIw(ca), ib = B.invIw(cb);
        const k = A.invMass + B.invMass + dot(cross(ia, rA), d) + dot(cross(ib, rB), d);
        return k > 1e-12 ? 1 / k : 0;
      };
      const vrel = sub(add(B.velocity, cross(B.angularVelocity, rB)), add(A.velocity, cross(A.angularVelocity, rA)));
      const vn = dot(vrel, n);
      const c: Contact = {
        a: A, b: B, p: r.p, n, depth: r.depth, rA, rB, t1, t2, mn: eff(n), m1: eff(t1), m2: eff(t2),
        bias: Math.min(10, Math.max(0, r.depth - 0.02) * 0.25 / h),     // push-out speed is capped so deep overlaps do not explode
        target: vn < -1.2 ? -e * vn : 0, mu, jn: 0, j1: 0, j2: 0, key,
      };
      if (prev) {                                                   // warm start from the nearest contact of the previous step
        let best = -1, bd = 0.09;
        for (let i = 0; i < prev.length; i++) { const d = Math.hypot(prev[i].p[0] - r.p[0], prev[i].p[1] - r.p[1], prev[i].p[2] - r.p[2]); if (d < bd) { bd = d; best = i; } }
        if (best >= 0) { c.jn = prev[best].jn * 0.9; c.j1 = prev[best].j1 * 0.9; c.j2 = prev[best].j2 * 0.9; }
      }
      out.push(c);
      if (this.onContact && !this.lastPairs.has(key)) this.onContact(A, B, r.p, -vn);
    }
  }

  private warmStart() {
    for (const c of this.contacts) {
      const P = add(add(mul(c.n, c.jn), mul(c.t1, c.j1)), mul(c.t2, c.j2));
      this.impulse(c.a, c.b, P, c.rA, c.rB);
    }
  }

  private storeCache() {
    const next = new Map<number, { p: V3; jn: number; j1: number; j2: number }[]>();
    for (const c of this.contacts) {
      let l = next.get(c.key);
      if (!l) { l = []; next.set(c.key, l); }
      l.push({ p: c.p, jn: c.jn, j1: c.j1, j2: c.j2 });
    }
    this.cache = next;
  }

  private impulse(A: RigidBody, B: RigidBody, P: V3, rA: V3, rB: V3) { applyImp(A, B, P[0], P[1], P[2], rA, rB); }

  private solveContacts() {
    for (const c of this.contacts) {
      const A = c.a, B = c.b, rA = c.rA, rB = c.rB, va = A.velocity, wa = A.angularVelocity, vb = B.velocity, wb = B.angularVelocity;
      // friction first (limited by the normal impulse of the previous iteration), then the normal constraint
      for (let k = 0; k < 2; k++) {
        const tn = k === 0 ? c.t1 : c.t2, m = k === 0 ? c.m1 : c.m2;
        const rx = vb[0] + wb[1] * rB[2] - wb[2] * rB[1] - va[0] - wa[1] * rA[2] + wa[2] * rA[1];
        const ry = vb[1] + wb[2] * rB[0] - wb[0] * rB[2] - va[1] - wa[2] * rA[0] + wa[0] * rA[2];
        const rz = vb[2] + wb[0] * rB[1] - wb[1] * rB[0] - va[2] - wa[0] * rA[1] + wa[1] * rA[0];
        const old = k === 0 ? c.j1 : c.j2, lim = c.mu * c.jn;
        const nj = Math.max(-lim, Math.min(lim, old - (rx * tn[0] + ry * tn[1] + rz * tn[2]) * m));
        const dj = nj - old;
        if (k === 0) c.j1 = nj; else c.j2 = nj;
        applyImp(A, B, tn[0] * dj, tn[1] * dj, tn[2] * dj, rA, rB);
      }
      const n = c.n;
      const rx = vb[0] + wb[1] * rB[2] - wb[2] * rB[1] - va[0] - wa[1] * rA[2] + wa[2] * rA[1];
      const ry = vb[1] + wb[2] * rB[0] - wb[0] * rB[2] - va[1] - wa[2] * rA[0] + wa[0] * rA[2];
      const rz = vb[2] + wb[0] * rB[1] - wb[1] * rB[0] - va[2] - wa[0] * rA[1] + wa[1] * rA[0];
      const vn = rx * n[0] + ry * n[1] + rz * n[2];
      const nj = Math.max(0, c.jn + (-vn + Math.max(c.bias, c.target)) * c.mn);
      const dj = nj - c.jn;
      c.jn = nj;
      applyImp(A, B, n[0] * dj, n[1] * dj, n[2] * dj, rA, rB);
    }
  }

  // ------------------------------------------------------------------------------------------------ shapes
  private segment(b: ShapeView): [V3, V3] {
    const s = b.shape as { halfHeight: number };
    const up = mul(b.axes[1], s.halfHeight);
    return [sub(b.position, up), add(b.position, up)];
  }

  private groundContacts(B: ShapeView, out: RawContact[]) {
    const g = this.ground!, s = B.shape;
    const probe = (p: V3, r: number) => {
      const gh = g.height(p[0], p[2]);
      const nrm = g.normal(p[0], p[2]);
      const depth = r - dot(sub(p, [p[0], gh, p[2]]), nrm);
      if (depth > 0) out.push({ p: sub(p, mul(nrm, r - depth * 0.5)), n: nrm, depth });
    };
    if (s.type === 'sphere') probe(B.position, s.radius);
    else if (s.type === 'capsule') { const [p0, p1] = this.segment(B); probe(p0, s.radius); probe(p1, s.radius); }
    else {
      for (let i = 0; i < 8; i++) {
        const sx = i & 1 ? 1 : -1, sy = i & 2 ? 1 : -1, sz = i & 4 ? 1 : -1;
        const p = add(add(add(B.position, mul(B.axes[0], sx * s.half[0])), mul(B.axes[1], sy * s.half[1])), mul(B.axes[2], sz * s.half[2]));
        probe(p, 0);
      }
    }
  }

  private pair(A: ShapeView, B: ShapeView, out: RawContact[]) {
    const sa = A.shape.type, sb = B.shape.type;
    if (sa === 'sphere' && sb === 'sphere') return sphereSphere(A.position, (A.shape as { radius: number }).radius, B.position, (B.shape as { radius: number }).radius, out);
    if (sa === 'box' && sb === 'box') return boxBox(A, B, out);
    if (sa === 'sphere' && sb === 'box') return sphereBox(A.position, (A.shape as { radius: number }).radius, B, out, true);
    if (sa === 'box' && sb === 'sphere') return sphereBox(B.position, (B.shape as { radius: number }).radius, A, out, false);
    // capsules: replace each capsule by spheres along its axis, then use the sphere routines
    const spheres = (b: ShapeView): { p: V3; r: number }[] => {
      const s = b.shape;
      if (s.type === 'sphere') return [{ p: b.position, r: s.radius }];
      if (s.type === 'capsule') { const [p0, p1] = this.segment(b); return [p0, add(mul(add(p0, p1), 0.5), [0, 0, 0]), p1].map((p) => ({ p, r: s.radius })); }
      return [];
    };
    if (sa === 'capsule' && sb === 'capsule') {
      const [a0, a1] = this.segment(A), [b0, b1] = this.segment(B);
      const [pa, pb] = closestSegments(a0, a1, b0, b1);
      return sphereSphere(pa, (A.shape as { radius: number }).radius, pb, (B.shape as { radius: number }).radius, out);
    }
    if (sa === 'capsule' && sb === 'sphere') {
      const [a0, a1] = this.segment(A);
      return sphereSphere(closestOnSegment(a0, a1, B.position), (A.shape as { radius: number }).radius, B.position, (B.shape as { radius: number }).radius, out);
    }
    if (sa === 'sphere' && sb === 'capsule') {
      const [b0, b1] = this.segment(B);
      return sphereSphere(A.position, (A.shape as { radius: number }).radius, closestOnSegment(b0, b1, A.position), (B.shape as { radius: number }).radius, out);
    }
    if (sa === 'capsule' && sb === 'box') { const tmp: RawContact[] = []; for (const s of spheres(A)) sphereBox(s.p, s.r, B, tmp, true); return keepDeepest(tmp, out, 2); }
    if (sa === 'box' && sb === 'capsule') { const tmp: RawContact[] = []; for (const s of spheres(B)) sphereBox(s.p, s.r, A, tmp, false); return keepDeepest(tmp, out, 2); }
  }

  // ------------------------------------------------------------------------------------------------ queries
  /** The nearest body hit by a ray (direction need not be unit length), or null. */
  raycast(origin: V3, dir: V3, maxDistance = Infinity): RayBodyHit | null {
    const d = norm(dir);
    let best: RayBodyHit | null = null;
    for (const b of this.bodies) for (const c of b.colliders) {
      const h = rayBody(c, origin, d);
      if (h && h.t >= 0 && h.t <= maxDistance && (!best || h.t < best.distance)) best = { body: b, distance: h.t, point: add(origin, mul(d, h.t)), normal: h.n };
    }
    return best;
  }

  /**
   * The moving spheres that stand in for every body with `pushParticles` in the GPU particle world: 8 floats each (x, y, z, radius,
   * vx, vy, vz, 0). A sphere is one sphere; a box becomes a row of spheres along its longest side (radius 0.6 x the cross-section
   * diagonal, so it is a coarse, slightly fat stand-in); a capsule a row along its axis. Capped at `max` spheres. The engine calls this
   * every frame and hands the result to the GPU world.
   */
  gpuSpheres(max = 16): Float32Array {
    const out: number[] = [];
    const push = (b: RigidBody, p: V3, r: number) => {
      if (out.length / 8 >= max) return;
      const v = add(b.velocity, cross(b.angularVelocity, sub(p, b.position)));
      out.push(p[0], p[1], p[2], r, v[0], v[1], v[2], 0);
    };
    for (const b of this.bodies) {
      if (!b.pushParticles) continue;
      for (const col of b.colliders) {
        const s = col.shape;
        if (s.type === 'sphere') push(b, col.position, s.radius);
        else if (s.type === 'capsule') {
          const ax = col.axes[1], n = Math.max(1, Math.ceil(s.halfHeight / s.radius));
          for (let i = -n; i <= n; i++) push(b, add(col.position, mul(ax, (i / n) * s.halfHeight)), s.radius);
        } else {
          const h = s.half, L = h[0] >= h[1] && h[0] >= h[2] ? 0 : h[1] >= h[2] ? 1 : 2;
          const o1 = h[(L + 1) % 3], o2 = h[(L + 2) % 3], r = Math.hypot(o1, o2) * 0.6;
          const n = Math.max(1, Math.min(6, Math.ceil(h[L] / r)));
          const span = Math.max(0, h[L] - r);
          for (let i = 0; i < n; i++) push(b, add(col.position, mul(col.axes[L], n === 1 ? 0 : (i / (n - 1) * 2 - 1) * span)), r);
        }
      }
    }
    return Float32Array.from(out);
  }

  /**
   * An explosion for the rigid bodies: every dynamic body within `radius` x 1.5 of the centre gets a speed change `speed` (cells/s, falling
   * off linearly to zero at that distance) directed away from the centre, applied at its nearest point so it also tumbles. Mass does not
   * matter (like the GPU world's `explode`, where every particle gets the same shock). Returns how many bodies were hit.
   * `engine.explode` calls this together with the GPU world's blast.
   */
  blast(x: number, y: number, z: number, radius: number, speed: number): number {
    const c: V3 = [x, y, z], reach = radius * 1.5;
    let hit = 0;
    for (const b of this.overlapSphere(c, reach)) {
      if (b.invMass === 0) continue;
      const d = sub(b.position, c), dist = len(d);
      if (dist >= reach) continue;
      const dir: V3 = dist > 1e-6 ? mul(d, 1 / dist) : [0, 1, 0];
      const k = 1 - dist / reach;
      const mass = 1 / b.invMass;
      // aim slightly upward so things fly instead of ploughing the ground
      const j = mul(norm([dir[0], dir[1] + 0.35, dir[2]]), speed * k * mass);
      b.applyImpulse(j, add(b.position, mul(dir, -Math.min(0.5, dist * 0.2))));
      hit++;
    }
    return hit;
  }

  /** Bodies whose bounding boxes overlap a sphere (cheap broad check; refine with your own test). */
  overlapSphere(center: V3, radius: number): RigidBody[] {
    return this.bodies.filter((b) => [0, 1, 2].every((k) => b.aabbMin[k] <= center[k] + radius && b.aabbMax[k] >= center[k] - radius));
  }

  /**
   * Push a vertical capsule (a character) out of the bodies it overlaps and report the corrected position: use it as the `collide`
   * callback of `FpsController` for walls made of bodies. `y` is the feet height, `height` the total height.
   */
  pushOutCapsule(x: number, y: number, z: number, radius: number, height: number): [number, number, number] {
    let p: V3 = [x, y, z];
    const probes = [y + radius, y + height * 0.5, y + height - radius];
    for (const b of this.bodies) for (const col of b.colliders) {
      if (col.aabbMax[0] < x - radius || col.aabbMin[0] > x + radius || col.aabbMax[2] < z - radius || col.aabbMin[2] > z + radius || col.aabbMax[1] < y + 0.3 || col.aabbMin[1] > y + height) continue;
      for (const py of probes) {
        const tmp: RawContact[] = [];
        const c: V3 = [p[0], py, p[2]];
        const s = col.shape;
        if (s.type === 'sphere') sphereSphere(c, radius, col.position, s.radius, tmp);
        else if (s.type === 'box') sphereBox(c, radius, col, tmp, true);
        else { const [b0, b1] = this.segment(col); sphereSphere(c, radius, closestOnSegment(b0, b1, c), s.radius, tmp); }
        for (const r of tmp) {                                         // r.n points from the character towards the body
          const push: V3 = [-r.n[0], 0, -r.n[2]];
          const l = Math.hypot(push[0], push[2]);
          if (l > 1e-6) { p = [p[0] + push[0] / l * r.depth, p[1], p[2] + push[2] / l * r.depth]; }
        }
      }
    }
    return p;
  }

  /**
   * Every contact of a shape (a character's capsule, a probe) with the bodies and the ground, WITHOUT changing anything: for each one
   * the body it touches (null = the ground), the normal pointing from the shape towards it (from the ground up into the shape for the
   * ground: check `body`), the penetration depth and the contact point. Used by `CharacterController`.
   */
  queryContacts(view: ShapeView, ignore?: RigidBody): { body: RigidBody | null; n: V3; depth: number; p: V3; lift?: number; liftDir?: V3 }[] {
    const out: { body: RigidBody | null; n: V3; depth: number; p: V3; lift?: number; liftDir?: V3 }[] = [];
    const raw: RawContact[] = [];
    for (const b of this.bodies) {
      if (b === ignore) continue;
      for (const c of b.colliders) {
        if (c.aabbMin[0] > view.aabbMax[0] || c.aabbMax[0] < view.aabbMin[0] || c.aabbMin[1] > view.aabbMax[1] || c.aabbMax[1] < view.aabbMin[1] || c.aabbMin[2] > view.aabbMax[2] || c.aabbMax[2] < view.aabbMin[2]) continue;
        raw.length = 0;
        this.pair(view, c, raw);
        for (const r of raw) out.push({ body: b, n: r.n, depth: r.depth, p: r.p, lift: r.lift, liftDir: r.liftDir });
      }
    }
    if (this.ground) {
      raw.length = 0;
      this.groundContacts(view, raw);
      for (const r of raw) out.push({ body: null, n: r.n, depth: r.depth, p: r.p });
    }
    return out;
  }
}

/** Apply impulse P at offsets rA / rB (from each centre of mass): A gets -P, B gets +P. Mutates the velocity arrays in place. */
function applyImp(A: RigidBody, B: RigidBody, px: number, py: number, pz: number, rA: V3, rB: V3) {
  if (A.invMass > 0) {
    const v = A.velocity, w = A.angularVelocity, m = A.iw, im = A.invMass;
    v[0] -= px * im; v[1] -= py * im; v[2] -= pz * im;
    const tx = rA[1] * pz - rA[2] * py, ty = rA[2] * px - rA[0] * pz, tz = rA[0] * py - rA[1] * px;
    w[0] -= m[0] * tx + m[1] * ty + m[2] * tz; w[1] -= m[3] * tx + m[4] * ty + m[5] * tz; w[2] -= m[6] * tx + m[7] * ty + m[8] * tz;
  }
  if (B.invMass > 0) {
    const v = B.velocity, w = B.angularVelocity, m = B.iw, im = B.invMass;
    v[0] += px * im; v[1] += py * im; v[2] += pz * im;
    const tx = rB[1] * pz - rB[2] * py, ty = rB[2] * px - rB[0] * pz, tz = rB[0] * py - rB[1] * px;
    w[0] += m[0] * tx + m[1] * ty + m[2] * tz; w[1] += m[3] * tx + m[4] * ty + m[5] * tz; w[2] += m[6] * tx + m[7] * ty + m[8] * tz;
  }
}

// ------------------------------------------------------------------------------------------------ geometry helpers
function sphereSphere(pa: V3, ra: number, pb: V3, rb: number, out: RawContact[]) {
  const d = sub(pb, pa), l = len(d), sum = ra + rb;
  if (l >= sum) return;
  const n: V3 = l > 1e-9 ? mul(d, 1 / l) : [0, 1, 0];
  out.push({ p: add(pa, mul(n, ra - (sum - l) * 0.5)), n, depth: sum - l });
}

/** Sphere centre `c` radius `r` against box `bx`. `flip`: the sphere is the FIRST body of the pair (normal from sphere to box); otherwise the box is first. */
function sphereBox(c: V3, r: number, bx: ShapeView, out: RawContact[], flip: boolean) {
  const s = bx.shape as { half: V3 };
  const d = sub(c, bx.position);
  const l: V3 = [dot(d, bx.axes[0]), dot(d, bx.axes[1]), dot(d, bx.axes[2])];
  const q: V3 = [Math.max(-s.half[0], Math.min(s.half[0], l[0])), Math.max(-s.half[1], Math.min(s.half[1], l[1])), Math.max(-s.half[2], Math.min(s.half[2], l[2]))];
  const diff: V3 = [l[0] - q[0], l[1] - q[1], l[2] - q[2]];
  const dist = len(diff);
  let nLocal: V3, depth: number, pLocal: V3;
  if (dist > 1e-9) {
    if (dist >= r) return;
    nLocal = mul(diff, 1 / dist); depth = r - dist; pLocal = q;
  } else {                                                          // the centre is inside the box: leave through the nearest face
    let ax = 0, best = Infinity;
    for (let k = 0; k < 3; k++) { const pen = s.half[k] - Math.abs(l[k]); if (pen < best) { best = pen; ax = k; } }
    nLocal = [0, 0, 0]; nLocal[ax] = l[ax] >= 0 ? 1 : -1;
    depth = best + r; pLocal = [l[0], l[1], l[2]]; pLocal[ax] = nLocal[ax] * s.half[ax];
  }
  // the sphere centre is above the top face plane and only touches an edge or corner of the top: how far up it must go to clear it
  let lift: number | undefined;
  if (dist > 1e-9 && l[1] > s.half[1] && (l[0] !== q[0] || l[2] !== q[2])) {
    const hd2 = (l[0] - q[0]) ** 2 + (l[2] - q[2]) ** 2;
    lift = Math.max(0, Math.sqrt(Math.max(0, r * r - hd2)) - (l[1] - q[1]));
  }
  const nWorld: V3 = [0, 1, 2].map((k) => bx.axes[0][k] * nLocal[0] + bx.axes[1][k] * nLocal[1] + bx.axes[2][k] * nLocal[2]) as V3;   // from the box towards the sphere
  const pWorld = add(bx.position, [0, 1, 2].map((k) => bx.axes[0][k] * pLocal[0] + bx.axes[1][k] * pLocal[1] + bx.axes[2][k] * pLocal[2]) as V3);
  out.push({ p: pWorld, n: flip ? mul(nWorld, -1) : nWorld, depth, lift, liftDir: lift !== undefined ? bx.axes[1] : undefined });
}

function keepDeepest(src: RawContact[], out: RawContact[], n: number) {
  src.sort((a, b) => b.depth - a.depth);
  for (let i = 0; i < Math.min(n, src.length); i++) out.push(src[i]);
}

function closestOnSegment(a: V3, b: V3, p: V3): V3 {
  const ab = sub(b, a), t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / Math.max(1e-12, dot(ab, ab))));
  return add(a, mul(ab, t));
}

function closestSegments(p1: V3, q1: V3, p2: V3, q2: V3): [V3, V3] {
  const d1 = sub(q1, p1), d2 = sub(q2, p2), r = sub(p1, p2);
  const a = dot(d1, d1), e = dot(d2, d2), f = dot(d2, r);
  let s = 0, t = 0;
  if (a <= 1e-12 && e <= 1e-12) return [p1, p2];
  if (a <= 1e-12) { t = Math.max(0, Math.min(1, f / e)); }
  else {
    const c = dot(d1, r);
    if (e <= 1e-12) { s = Math.max(0, Math.min(1, -c / a)); }
    else {
      const b = dot(d1, d2), den = a * e - b * b;
      s = den > 1e-12 ? Math.max(0, Math.min(1, (b * f - c * e) / den)) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = Math.max(0, Math.min(1, -c / a)); }
      else if (t > 1) { t = 1; s = Math.max(0, Math.min(1, (b - c) / a)); }
    }
  }
  return [add(p1, mul(d1, s)), add(p2, mul(d2, t))];
}

/** Box against box: separating-axis test, then a contact manifold by clipping the incident face against the reference face. */
function boxBox(A: ShapeView, B: ShapeView, out: RawContact[]) {
  const hA = (A.shape as { half: V3 }).half, hB = (B.shape as { half: V3 }).half;
  const aA = A.axes, aB = B.axes, d = sub(B.position, A.position);
  let bestSep = -Infinity, bestAxis = -1, bestN: V3 = [0, 1, 0];
  const test = (L: V3, idx: number, bias: number): boolean => {
    const l = len(L);
    if (l < 1e-6) return true;
    const u = mul(L, 1 / l);
    const ra = hA[0] * Math.abs(dot(aA[0], u)) + hA[1] * Math.abs(dot(aA[1], u)) + hA[2] * Math.abs(dot(aA[2], u));
    const rb = hB[0] * Math.abs(dot(aB[0], u)) + hB[1] * Math.abs(dot(aB[1], u)) + hB[2] * Math.abs(dot(aB[2], u));
    const dd = dot(d, u);
    const sep = Math.abs(dd) - (ra + rb);
    if (sep > 0) return false;
    if (sep * bias > bestSep) { bestSep = sep * bias; bestAxis = idx; bestN = dd >= 0 ? u : mul(u, -1); }
    return true;
  };
  for (let i = 0; i < 3; i++) if (!test(aA[i], i, 1)) return;
  for (let i = 0; i < 3; i++) if (!test(aB[i], 3 + i, 1)) return;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) if (!test(cross(aA[i], aB[j]), 6 + i * 3 + j, 1.05)) return;   // edge axes must beat faces clearly
  if (bestAxis < 0) return;
  if (bestAxis >= 6) {
    // edge - edge: the closest points of the two edges
    const i = Math.floor((bestAxis - 6) / 3), j = (bestAxis - 6) % 3;
    const pa = add(A.position, [0, 0, 0]);
    let ca: V3 = pa, cb: V3 = B.position;
    for (let k = 0; k < 3; k++) {
      if (k !== i) ca = add(ca, mul(aA[k], dot(bestN, aA[k]) > 0 ? hA[k] : -hA[k]));
      if (k !== j) cb = add(cb, mul(aB[k], dot(bestN, aB[k]) > 0 ? -hB[k] : hB[k]));
    }
    const [p, q] = closestSegments(sub(ca, mul(aA[i], hA[i])), add(ca, mul(aA[i], hA[i])), sub(cb, mul(aB[j], hB[j])), add(cb, mul(aB[j], hB[j])));
    out.push({ p: mul(add(p, q), 0.5), n: bestN, depth: -bestSep / 1.05 });
    return;
  }
  // face contact: pick the reference box (the one owning the separating axis) and clip the other's incident face
  const refIsA = bestAxis < 3;
  const ref = refIsA ? A : B, inc = refIsA ? B : A;
  const refAxis = refIsA ? bestAxis : bestAxis - 3;
  const refN: V3 = refIsA ? bestN : mul(bestN, -1);                    // outward from the reference box
  const rh = (ref.shape as { half: V3 }).half, ih = (inc.shape as { half: V3 }).half;
  const refCenter = add(ref.position, mul(refN, rh[refAxis]));
  let ia = 0, bd = -1;
  for (let k = 0; k < 3; k++) { const dd = Math.abs(dot(inc.axes[k], refN)); if (dd > bd) { bd = dd; ia = k; } }
  const sgn = dot(inc.axes[ia], refN) > 0 ? -1 : 1;
  const ic = add(inc.position, mul(inc.axes[ia], sgn * ih[ia]));
  const k1 = (ia + 1) % 3, k2 = (ia + 2) % 3;
  let poly: V3[] = [
    add(add(ic, mul(inc.axes[k1], ih[k1])), mul(inc.axes[k2], ih[k2])), add(sub(ic, mul(inc.axes[k1], ih[k1])), mul(inc.axes[k2], ih[k2])),
    sub(sub(ic, mul(inc.axes[k1], ih[k1])), mul(inc.axes[k2], ih[k2])), sub(add(ic, mul(inc.axes[k1], ih[k1])), mul(inc.axes[k2], ih[k2])),
  ];
  for (let s = 1; s <= 2; s++) {
    const ax = ref.axes[(refAxis + s) % 3], hh = rh[(refAxis + s) % 3];
    for (const sign of [1, -1]) {
      const nxt: V3[] = [];
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i], q = poly[(i + 1) % poly.length];
        const dp = sign * dot(sub(p, ref.position), ax) - hh, dq = sign * dot(sub(q, ref.position), ax) - hh;
        if (dp <= 0) nxt.push(p);
        if ((dp < 0 && dq > 0) || (dp > 0 && dq < 0)) nxt.push(add(p, mul(sub(q, p), dp / (dp - dq))));
      }
      poly = nxt;
      if (!poly.length) return;
    }
  }
  const pts: RawContact[] = [];
  for (const v of poly) {
    const depth = dot(sub(refCenter, v), refN);
    if (depth < -0.02) continue;
    pts.push({ p: add(v, mul(refN, depth * 0.5)), n: bestN, depth: Math.max(depth, 0) });
  }
  if (pts.length <= 4) { out.push(...pts); return; }
  // keep four well spread points: the deepest, the farthest from it, then the two that make the biggest quad
  const first = pts.reduce((m, c) => (c.depth > m.depth ? c : m));
  const second = pts.reduce((m, c) => (len(sub(c.p, first.p)) > len(sub(m.p, first.p)) ? c : m));
  const area = (a: V3, b: V3, c: V3) => len(cross(sub(b, a), sub(c, a)));
  const third = pts.filter((c) => c !== first && c !== second).reduce((m, c) => (area(first.p, second.p, c.p) > area(first.p, second.p, m.p) ? c : m));
  const fourth = pts.filter((c) => c !== first && c !== second && c !== third).reduce((m, c) => (area(first.p, second.p, c.p) < area(first.p, second.p, m.p) ? c : m));
  out.push(first, second, third, fourth);
}

function rayBody(b: ShapeView, o: V3, d: V3): { t: number; n: V3 } | null {
  const s = b.shape;
  if (s.type === 'sphere') return raySphere(o, d, b.position, s.radius);
  if (s.type === 'box') {
    const oo = sub(o, b.position);
    const lo: V3 = [dot(oo, b.axes[0]), dot(oo, b.axes[1]), dot(oo, b.axes[2])], ld: V3 = [dot(d, b.axes[0]), dot(d, b.axes[1]), dot(d, b.axes[2])];
    let t0 = -Infinity, t1 = Infinity, ax = 0, sg = 1;
    for (let k = 0; k < 3; k++) {
      if (Math.abs(ld[k]) < 1e-12) { if (Math.abs(lo[k]) > s.half[k]) return null; continue; }
      let ta = (-s.half[k] - lo[k]) / ld[k], tb = (s.half[k] - lo[k]) / ld[k], sgn = -1;
      if (ta > tb) { [ta, tb] = [tb, ta]; sgn = 1; }
      if (ta > t0) { t0 = ta; ax = k; sg = sgn; }
      if (tb < t1) t1 = tb;
      if (t0 > t1) return null;
    }
    if (t1 < 0) return null;
    const t = t0 >= 0 ? t0 : 0;
    return { t, n: mul(b.axes[ax], sg) };
  }
  // capsule: the nearest of the cylinder wall and the two end spheres
  const up = mul(b.axes[1], s.halfHeight), p0 = sub(b.position, up), p1 = add(b.position, up);
  let best: { t: number; n: V3 } | null = null;
  for (const h of [raySphere(o, d, p0, s.radius), raySphere(o, d, p1, s.radius), rayCylinder(o, d, p0, p1, s.radius)]) if (h && h.t >= 0 && (!best || h.t < best.t)) best = h;
  return best;
}

function raySphere(o: V3, d: V3, c: V3, r: number): { t: number; n: V3 } | null {
  const oc = sub(o, c), b = dot(oc, d), cc = dot(oc, oc) - r * r;
  const disc = b * b - cc;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  if (t < 0) return cc < 0 ? { t: 0, n: norm(oc) } : null;
  return { t, n: norm(add(oc, mul(d, t))) };
}

function rayCylinder(o: V3, d: V3, p0: V3, p1: V3, r: number): { t: number; n: V3 } | null {
  const ax = sub(p1, p0), L2 = dot(ax, ax);
  if (L2 < 1e-12) return null;
  const oc = sub(o, p0), dd = dot(d, ax), od = dot(oc, ax);
  const a = L2 - dd * dd, b = L2 * dot(oc, d) - od * dd, c = L2 * dot(oc, oc) - od * od - r * r * L2;
  if (Math.abs(a) < 1e-12) return null;
  const disc = b * b - a * c;
  if (disc < 0) return null;
  const t = (-b - Math.sqrt(disc)) / a;
  const y = od + t * dd;
  if (y < 0 || y > L2) return null;
  const p = add(o, mul(d, t)), cp = add(p0, mul(ax, y / L2));
  return { t, n: norm(sub(p, cp)) };
}

// ------------------------------------------------------------------------------------------------ joints
/** Base of the joints: constrains body `a` (and `b`, or the world when `b` is null) with rows solved together with the contacts. */
export abstract class Joint {
  constructor(public a: RigidBody, public b: RigidBody | null) {}
  abstract prepare(h: number): void;
  abstract solve(h: number): void;
  protected get B(): RigidBody { return this.b ?? WORLD_ANCHOR; }
}
const WORLD_ANCHOR = new RigidBody({ shape: { type: 'sphere', radius: 0.1 }, mass: 0 });

/** Solve a 3-DOF point constraint rA(anchor) = rB(anchor): returns after applying the corrective impulse. */
function pointConstraint(A: RigidBody, B: RigidBody, anchorA: V3, anchorB: V3, h: number, beta: number) {
  const rA = qrotv(A.quaternion, anchorA), rB = qrotv(B.quaternion, anchorB);
  const pa = add(A.position, rA), pb = add(B.position, rB);
  const err = sub(pb, pa);
  const vr = sub(add(B.velocity, cross(B.angularVelocity, rB)), add(A.velocity, cross(A.angularVelocity, rA)));
  for (let k = 0; k < 3; k++) {
    const d: V3 = [0, 0, 0]; d[k] = 1;
    const ia = A.invIw(cross(rA, d)), ib = B.invIw(cross(rB, d));
    const kk = A.invMass + B.invMass + dot(cross(ia, rA), d) + dot(cross(ib, rB), d);
    if (kk < 1e-12) continue;
    const vk = dot(add(sub(add(B.velocity, cross(B.angularVelocity, rB)), add(A.velocity, cross(A.angularVelocity, rA))), [0, 0, 0]), d);
    const j = (-vk - beta / h * err[k]) / kk;
    const P: V3 = [0, 0, 0]; P[k] = j;
    if (A.invMass > 0) { A.velocity = sub(A.velocity, mul(P, A.invMass)); A.angularVelocity = sub(A.angularVelocity, A.invIw(cross(rA, P))); }
    if (B.invMass > 0) { B.velocity = add(B.velocity, mul(P, B.invMass)); B.angularVelocity = add(B.angularVelocity, B.invIw(cross(rB, P))); }
  }
  void vr;
}

/** Remove relative angular velocity about world `axis` (with a position-style bias for the angle error `err`). */
function angularRow(A: RigidBody, B: RigidBody, axis: V3, err: number, h: number, beta: number) {
  const ia = A.invIw(axis), ib = B.invIw(axis);
  const kk = dot(axis, ia) + dot(axis, ib);
  if (kk < 1e-12) return;
  const rel = dot(sub(B.angularVelocity, A.angularVelocity), axis);
  const j = (-rel - beta / h * err) / kk;
  if (A.invMass > 0) A.angularVelocity = sub(A.angularVelocity, mul(ia, j));
  if (B.invMass > 0) B.angularVelocity = add(B.angularVelocity, mul(ib, j));
}

/** Two bodies share a point (a shoulder, a chain link). `anchorA` / `anchorB` are in each body's local space. */
export class BallJoint extends Joint {
  constructor(a: RigidBody, b: RigidBody | null, public anchorA: V3, public anchorB: V3) { super(a, b); }
  prepare() {}
  solve(h: number) { pointConstraint(this.a, this.B, this.anchorA, this.anchorB, h, 0.2); }
}

/**
 * A ball joint with LIMITS, for the shoulders, hips and neck of a ragdoll: `swing` is the largest angle (radians) the bone may tilt away from its rest direction, `twist` how far it may
 * turn about its own axis (the local y of body `a`, which is the axis of a capsule). The rest pose is the pose the joint was made in. The limits are soft rows in the same solver
 * (they push back, they do not stop dead), and only act past the limit. Without them a ragdoll folds its limbs through the body and twists its skin like a wrung cloth.
 */
export class ConeJoint extends BallJoint {
  private rest: Q;
  private accSwing = 0;
  private accTwist = 0;
  constructor(a: RigidBody, b: RigidBody | null, anchorA: V3, anchorB: V3, public swing = 1.2, public twist = 0.8) {
    super(a, b, anchorA, anchorB);
    this.rest = qmulq(qconjq(this.B.quaternion), a.quaternion);          // the rotation of a in b's frame, now
  }
  prepare() { this.accSwing = 0; this.accTwist = 0; }
  solve(h: number) {
    super.solve(h);
    const A = this.a, B = this.B;
    let d = qmulq(qconjq(this.rest), qmulq(qconjq(B.quaternion), A.quaternion));      // the rotation away from the rest pose, in a's frame
    if (d[3] < 0) d = [-d[0], -d[1], -d[2], -d[3]];
    const base = qmulq(B.quaternion, this.rest);                                       // a's rest orientation in the world
    const twistAng = 2 * Math.atan2(d[1], d[3]);                                       // about a's own axis (y)
    const tl = Math.hypot(d[1], d[3]) || 1, tq: Q = [0, d[1] / tl, 0, d[3] / tl];
    const s = qmulq(d, qconjq(tq)), sv = Math.hypot(s[0], s[1], s[2]), swingAng = 2 * Math.atan2(sv, s[3]);
    if (swingAng > this.swing + 0.02 && sv > 1e-6) this.accSwing = this.row(qrotv(base, [s[0] / sv, s[1] / sv, s[2] / sv]), swingAng - this.swing - 0.02, h, this.accSwing);
    if (Math.abs(twistAng) > this.twist + 0.02) {
      const sign = twistAng > 0 ? 1 : -1;
      this.accTwist = this.row(mul(qrotv(base, [0, 1, 0]), sign), Math.abs(twistAng) - this.twist - 0.02, h, this.accTwist);
    }
  }
  /** Push the relative spin about `axis` back (never the other way) by `excess` radians; returns the accumulated impulse. */
  private row(axis: V3, excess: number, h: number, acc: number): number {
    const A = this.a, B = this.B, ia = A.invIw(axis), ib = B.invIw(axis), kk = dot(axis, ia) + dot(axis, ib);
    if (kk < 1e-12) return acc;
    const rel = dot(sub(A.angularVelocity, B.angularVelocity), axis);
    const total = Math.min(0, acc + (-rel - 0.1 / h * excess) / kk), j = total - acc;
    if (A.invMass > 0) A.angularVelocity = add(A.angularVelocity, mul(ia, j));
    if (B.invMass > 0) B.angularVelocity = sub(B.angularVelocity, mul(ib, j));
    return total;
  }
}

/**
 * A door hinge: a shared point plus the two local axes kept parallel (rotation only about that axis).
 * `limits` = [min, max] radians of rotation from the pose the joint was made in (positive = A turning right-handed about axis A relative to B); `motor` drives
 * the relative spin to `speed` rad/s using at most `maxTorque` (a wheel, a door closer, a servo). `angle` is the current unwrapped angle.
 */
export class HingeJoint extends Joint {
  /** Current hinge angle in radians (rotation of body A relative to B about axis A, so a door on a world hinge turns positive when it swings right-handed; 0 at the pose the joint was made in; keeps counting past one full turn). */
  angle = 0;
  /** Drive the hinge: `speed` in rad/s, at most `maxTorque` (mass x cells^2 / s^2). Set to null to free it. */
  motor: { speed: number; maxTorque: number } | null = null;
  /** A torsion spring pulling `angle` back to `target` (default 0): torque = stiffness x error + damping x rate. Soft constraint, stable at any stiffness. A suspension arm is a hinge with this and `limits`. */
  spring: { stiffness: number; damping: number; target?: number } | null = null;
  private accSpring = 0;
  /** How hard the solver pulls the two hinge axes back into line each step (0..1, default 0.2; vehicles use more). */
  alignBeta = 0.2;
  private refA: V3 = [1, 0, 0];
  private refB: V3 = [1, 0, 0];
  private last = 0;
  constructor(a: RigidBody, b: RigidBody | null, public anchorA: V3, public anchorB: V3, public axisA: V3, public axisB: V3, public limits: [number, number] | null = null) {
    super(a, b);
    const A = a, B = this.B;
    const wa = norm(qrotv(A.quaternion, axisA));
    const ref: V3 = Math.abs(wa[0]) > 0.7 ? [0, 1, 0] : [1, 0, 0];
    const u = norm(cross(wa, ref));                                    // world reference direction perpendicular to the axis
    const inv = (q: Q): Q => [-q[0], -q[1], -q[2], q[3]];
    this.refA = qrotv(inv(A.quaternion), u);
    this.refB = qrotv(inv(B.quaternion), u);
  }
  private measure(): number {
    const A = this.a, B = this.B;
    const wa = norm(qrotv(A.quaternion, this.axisA));
    const ra = qrotv(A.quaternion, this.refA), rb = qrotv(B.quaternion, this.refB);
    const raise = (v: V3): V3 => { const d = dot(v, wa); return norm([v[0] - wa[0] * d, v[1] - wa[1] * d, v[2] - wa[2] * d]); };
    const x = raise(ra), y = raise(rb);
    return Math.atan2(dot(cross(y, x), wa), dot(x, y));      // rotation of A relative to B
  }
  prepare() {
    const m = this.measure();
    let d = m - this.last;                                             // unwrap across +-pi
    if (d > Math.PI) d -= 2 * Math.PI; else if (d < -Math.PI) d += 2 * Math.PI;
    this.angle += d; this.last = m;
    this.accLimit = 0; this.accMotor = 0; this.accSpring = 0;
    if (this.motor && this.motor.maxTorque > 0) { this.a.wake(); this.b?.wake(); }
  }
  private accLimit = 0;
  private accMotor = 0;
  solve(h: number) {
    const A = this.a, B = this.B;
    pointConstraint(A, B, this.anchorA, this.anchorB, h, 0.2);
    const wa = norm(qrotv(A.quaternion, this.axisA)), wb = norm(qrotv(B.quaternion, this.axisB));
    const e = cross(wa, wb);                                           // misalignment of the axes
    const ref = Math.abs(wa[0]) > 0.7 ? [0, 1, 0] as V3 : [1, 0, 0] as V3;
    const u = norm(cross(wa, ref)), v = cross(wa, u);
    angularRow(A, B, u, dot(e, u), h, this.alignBeta);
    angularRow(A, B, v, dot(e, v), h, this.alignBeta);
    const ia = A.invIw(wa), ib = B.invIw(wa), kk = dot(wa, ia) + dot(wa, ib);
    if (kk < 1e-12) return;
    const apply = (j: number) => {
      if (A.invMass > 0) A.angularVelocity = add(A.angularVelocity, mul(ia, j));
      if (B.invMass > 0) B.angularVelocity = sub(B.angularVelocity, mul(ib, j));
    };
    const rel = () => dot(sub(A.angularVelocity, B.angularVelocity), wa);   // angle rate: A spinning relative to B
    if (this.spring) {
      const { stiffness: k, damping: d } = this.spring;
      const C = this.angle - (this.spring.target ?? 0);
      const gamma = 1 / (h * (d + h * k)), bias = C * h * k * gamma;
      const j = -(rel() + bias + gamma * this.accSpring) / (kk + gamma);
      this.accSpring += j; apply(j);
    }
    if (this.motor && this.motor.maxTorque > 0) {
      const max = this.motor.maxTorque * h;
      const j = (this.motor.speed - rel()) / kk;
      const acc = Math.max(-max, Math.min(max, this.accMotor + j));
      apply(acc - this.accMotor); this.accMotor = acc;
    }
    if (this.limits) {
      const [lo, hi] = this.limits;
      const C = this.angle >= hi ? hi - this.angle : this.angle <= lo ? this.angle - lo : 1;   // < 0 = past a limit
      if (C < 0) {
        const lower = this.angle <= lo;
        const j = (-rel() * (lower ? 1 : -1) - 0.2 / h * C) / kk * (lower ? 1 : -1);
        const acc = lower ? Math.max(0, this.accLimit + j) : Math.min(0, this.accLimit + j);
        apply(acc - this.accLimit); this.accLimit = acc;
      }
    }
  }
}

/** A rope or rod: keeps two anchor points at `length` (a rope only pulls when `rope` is true). `stiffness` < 1 makes it springy. */
export class DistanceJoint extends Joint {
  constructor(a: RigidBody, b: RigidBody | null, public anchorA: V3, public anchorB: V3, public length: number, public rope = false, public stiffness = 1) { super(a, b); }
  prepare() {}
  solve(h: number) {
    const A = this.a, B = this.B;
    const rA = qrotv(A.quaternion, this.anchorA), rB = qrotv(B.quaternion, this.anchorB);
    const d = sub(add(B.position, rB), add(A.position, rA)), l = len(d);
    if (l < 1e-9 || (this.rope && l <= this.length)) return;
    const n = mul(d, 1 / l);
    const ia = A.invIw(cross(rA, n)), ib = B.invIw(cross(rB, n));
    const kk = A.invMass + B.invMass + dot(cross(ia, rA), n) + dot(cross(ib, rB), n);
    if (kk < 1e-12) return;
    const vn = dot(sub(add(B.velocity, cross(B.angularVelocity, rB)), add(A.velocity, cross(A.angularVelocity, rA))), n);
    const j = (-vn - 0.2 / h * (l - this.length) * this.stiffness) / kk;
    const P = mul(n, j);
    if (A.invMass > 0) { A.velocity = sub(A.velocity, mul(P, A.invMass)); A.angularVelocity = sub(A.angularVelocity, A.invIw(cross(rA, P))); }
    if (B.invMass > 0) { B.velocity = add(B.velocity, mul(P, B.invMass)); B.angularVelocity = add(B.angularVelocity, B.invIw(cross(rB, P))); }
  }
}

/** Glue two bodies together (welded): a point constraint plus all three rotations locked at the pose they have when the joint is made. */
export class FixedJoint extends Joint {
  private rel: Q;
  constructor(a: RigidBody, b: RigidBody | null, public anchorA: V3, public anchorB: V3) {
    super(a, b);
    const B = b ?? WORLD_ANCHOR;
    this.rel = qmulq([-a.quaternion[0], -a.quaternion[1], -a.quaternion[2], a.quaternion[3]], B.quaternion);
  }
  prepare() {}
  solve(h: number) {
    const A = this.a, B = this.B;
    pointConstraint(A, B, this.anchorA, this.anchorB, h, 0.2);
    const target = qmulq(A.quaternion, this.rel);
    const dq = qmulq(B.quaternion, [-target[0], -target[1], -target[2], target[3]]);
    const s = dq[3] < 0 ? -1 : 1;
    const e: V3 = [dq[0] * 2 * s, dq[1] * 2 * s, dq[2] * 2 * s];        // small-angle rotation error (B relative to where it should be)
    for (let k = 0; k < 3; k++) { const ax: V3 = [0, 0, 0]; ax[k] = 1; angularRow(A, B, ax, e[k], h, 0.2); }
  }
}
