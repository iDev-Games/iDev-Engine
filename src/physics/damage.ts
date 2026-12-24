import { Geometry } from '../render/geometry';
import type { ModelMeshes } from '../render/modelMeshes';
import { Object3D, Skeleton, type Mesh } from '../render/sceneMesh';
import { SoftBody, type SoftBodyOptions } from './softbody';
import type { PhysicsWorld, RigidBody } from './bodies';
import type { Vehicle } from './vehicle';

type V3 = [number, number, number];
type Q = [number, number, number, number];

export interface CarDamageOptions {
  /** Closing speed (cells per second) a crash needs before it leaves a mark (default 6, about 3 m/s). */
  threshold?: number;
  /** How far a hard crash pushes the metal in, in cells (default 2.2 at 40 cells/s, scaled with speed). */
  maxDent?: number;
  /** Damage a panel (door, bonnet) takes before it hangs open (0..1) and before it tears off (1). Higher = tougher (default 1). */
  toughness?: number;
  /**
   * SOFT BODY (default on): the car is a lattice of nodes and beams (`SoftBody`) and its meshes are skinned to it on the GPU, so a hit pushes the metal in, the dent spreads, the elastic part springs back
   * with a wobble and the plastic part stays (the roof rack, bumper and panels bend together). `false` is the old way (the vertices near the hit are moved once). Pass options to tune the lattice.
   */
  soft?: boolean | SoftBodyOptions;
  /** Called after every counted crash with the local impact point, the closing speed and the new total. */
  onHit?: (info: { point: V3; speed: number; total: number }) => void;
}

const qmul = (a: Q, b: Q): Q => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qrot = (q: Q, v: V3): V3 => {
  const [x, y, z, w] = q, tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
};
const qinv = (q: Q): Q => [-q[0], -q[1], -q[2], q[3]];
const hash3 = (x: number, y: number, z: number) => { const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return s - Math.floor(s); };

interface Piece { mesh: Mesh; offset: V3; panel: string | null }
interface Panel { name: string; mesh: Mesh; centre: V3; half: V3; damage: number; gone: boolean; body: RigidBody | null; kind: 'bonnet' | 'door' | 'other'; side: number }

/**
 * CAR DAMAGE: crashes dent the body, scuff the paint and, when a door or the bonnet is hit hard enough, bend it open and finally tear it off as a loose rigid body.
 *
 * ```ts
 * const visual = meshesFromModel(model, { materials, origin });
 * const car = new Vehicle(physics, engine.scene, { ...rig, visual: { chassis: visual.body, wheels: visual.wheels } });
 * const damage = new CarDamage(physics, engine.scene, car, visual);
 * // every frame: damage.update();   damage.repair(); puts everything back
 * ```
 *
 * How: it listens to `physics.onContact` for crashes of the chassis (closing speed over `threshold`), finds the impact point and direction in the car's own frame, then
 * (in `update`) rebuilds the geometry of every mesh near that point with the vertices pushed along the direction of travel (smooth falloff, irregular crumple, flatter
 * on faces that point at the hit), darkens the paint, and recomputes the normals there so the dent catches the light. Door and bonnet meshes (the joint parts of the
 * model) collect damage by distance to the impact; they swing open as it grows and at 1 they leave the car as boxes you can drive over.
 * @experimental
 */
export class CarDamage {
  /** Crashes counted so far, the total depth of metal pushed in (cells) and the panels that came off. */
  hits = 0;
  depth = 0;
  readonly gone: string[] = [];
  /** The beam lattice the meshes are skinned to (null with `soft: false`). */
  soft: SoftBody | null = null;
  private nodes: Object3D[] = [];
  private readonly softParts: { mesh: Mesh; geo: Geometry; skeleton: Skeleton; panel: string | null }[] = [];
  private prevVel: V3 | null = null;
  private readonly pieces: Piece[] = [];
  private readonly panels: Panel[] = [];
  private readonly original = new Map<Mesh, Geometry>();
  private readonly queue: { p: V3; dir: V3; speed: number }[] = [];
  private readonly detached: RigidBody[] = [];
  private prev: PhysicsWorld['onContact'];
  private readonly mine: PhysicsWorld['onContact'];
  private lastHit = 0;
  private readonly opt: Required<Omit<CarDamageOptions, 'onHit' | 'soft'>> & Pick<CarDamageOptions, 'onHit'>;

  constructor(private readonly physics: PhysicsWorld, private readonly scene: { add(m: Mesh): unknown; remove?(m: Mesh): unknown } | null, private readonly car: Vehicle, private readonly visual: ModelMeshes, o: CarDamageOptions = {}) {
    this.opt = { threshold: o.threshold ?? 6, maxDent: o.maxDent ?? 2.2, toughness: o.toughness ?? 1, onHit: o.onHit };
    for (const [name, mesh] of Object.entries(visual.parts)) {
      this.panels.push({ name, mesh, centre: [0, 0, 0], half: [0.1, 0.1, 0.1], damage: 0, gone: false, body: null, kind: name.startsWith('door') ? 'door' : name === 'bonnet' ? 'bonnet' : 'other', side: name.endsWith('L') ? 1 : -1 });
    }
    // pieces: the body's mesh kinds (not under a panel) with offset 0, and each panel's kinds with the panel's position as the offset
    const panelMeshes = new Set(this.panels.map((p) => p.mesh));
    const body = (m: Object3D) => { const mesh = m as Mesh; if (mesh.geometry) { this.pieces.push({ mesh, offset: [0, 0, 0], panel: null }); this.original.set(mesh, mesh.geometry); } for (const c of m.children) if (!panelMeshes.has(c as Mesh)) body(c); };
    body(visual.body);
    for (const p of this.panels) {
      const add = (m: Object3D) => { const mesh = m as Mesh; if (mesh.geometry) { this.pieces.push({ mesh, offset: [...p.mesh.position] as V3, panel: p.name }); this.original.set(mesh, mesh.geometry); } for (const c of m.children) add(c); };
      add(p.mesh);
      // the box of the panel, in the chassis frame
      const lo: V3 = [1e9, 1e9, 1e9], hi: V3 = [-1e9, -1e9, -1e9];
      for (const pc of this.pieces) if (pc.panel === p.name) { const g = pc.mesh.geometry; for (let i = 0; i < g.vertexCount; i++) for (let k = 0; k < 3; k++) { const v = g.positions[i * 3 + k] + pc.offset[k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } }
      p.centre = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
      p.half = [Math.max(0.04, (hi[0] - lo[0]) / 2), Math.max(0.04, (hi[1] - lo[1]) / 2), Math.max(0.04, (hi[2] - lo[2]) / 2)];
    }
    if (o.soft !== false) this.buildSoft(typeof o.soft === 'object' ? o.soft : {});
    this.prev = physics.onContact;
    this.mine = (a, b, pt, speed) => { this.prev?.(a, b, pt, speed); this.contact(a, b, pt, speed); };
    physics.onContact = this.mine;
  }

  /** The lattice over the whole car (body and panels) and the skinned copies of every piece: joint k of a skeleton is a node, its inverse bind matrix a translation by (the piece's offset - the node's rest position). */
  private buildSoft(o: SoftBodyOptions) {
    const lo: V3 = [1e9, 1e9, 1e9], hi: V3 = [-1e9, -1e9, -1e9];
    for (const pc of this.pieces) { const g = pc.mesh.geometry; for (let i = 0; i < g.vertexCount; i++) for (let k = 0; k < 3; k++) { const v = g.positions[i * 3 + k] + pc.offset[k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; } }
    const sb = new SoftBody([lo[0] - 0.05, lo[1] - 0.05, lo[2] - 0.05], [hi[0] + 0.05, hi[1] + 0.05, hi[2] + 0.05], o);
    this.soft = sb;
    this.nodes = Array.from({ length: sb.n }, (_, i) => { const nd = new Object3D(); nd.position = [sb.rest[i * 3], sb.rest[i * 3 + 1], sb.rest[i * 3 + 2]]; this.visual.body.add(nd); return nd; });
    // ONE skeleton for every piece: the offset of a panel (its hinge) is baked into its vertices, so all of them are in the chassis frame and the joint matrices are worked out once a frame
    const ibm = new Float32Array(sb.n * 16);
    for (let k = 0; k < sb.n; k++) ibm.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -sb.rest[k * 3], -sb.rest[k * 3 + 1], -sb.rest[k * 3 + 2], 1], k * 16);
    const sk = new Skeleton(this.nodes, ibm);
    for (const pc of this.pieces) {
      const g = pc.mesh.geometry, { joints, weights } = sb.bind(g.positions, pc.offset);
      let pos = g.positions;
      if (pc.offset[0] !== 0 || pc.offset[1] !== 0 || pc.offset[2] !== 0) { pos = Float32Array.from(g.positions); for (let i = 0; i < pos.length; i += 3) { pos[i] += pc.offset[0]; pos[i + 1] += pc.offset[1]; pos[i + 2] += pc.offset[2]; } }
      const sg = new Geometry({ positions: pos, normals: g.normals, uvs: g.uvs, colors: g.colors ?? undefined, indices: g.indices, joints, weights });
      pc.mesh.geometry = sg; pc.mesh.skeleton = sk; pc.mesh.frustumCulled = false;
      this.softParts.push({ mesh: pc.mesh, geo: sg, skeleton: sk, panel: pc.panel });
    }
  }

  private syncNodes() {
    const sb = this.soft!;
    for (let i = 0; i < sb.n; i++) {
      const nd = this.nodes[i], p = nd.position;
      p[0] = sb.pos[i * 3]; p[1] = sb.pos[i * 3 + 1]; p[2] = sb.pos[i * 3 + 2];
      const q = nd.quaternion; q[0] = sb.quat[i * 4]; q[1] = sb.quat[i * 4 + 1]; q[2] = sb.quat[i * 4 + 2]; q[3] = sb.quat[i * 4 + 3];
    }
  }

  private contact(a: RigidBody, b: RigidBody, pt: V3, speed: number) {
    const ch = this.car.chassis;
    if (a !== ch && b !== ch) return;
    const other = a === ch ? b : a;
    if (this.car.wheels.includes(other)) return;
    const ground = other.invMass === 0 && other.position[0] === 0 && other.position[1] === 0 && other.position[2] === 0;
    if (speed < this.opt.threshold * (ground ? 1.8 : 1)) return;
    const now = performance.now();
    if (now - this.lastHit < 60) return;
    this.lastHit = now;
    const q = ch.quaternion as Q, qi = qinv(q);
    const local = qrot(qi, [pt[0] - ch.position[0], pt[1] - ch.position[1], pt[2] - ch.position[2]]);
    let rel: V3 = [ch.velocity[0] - other.velocity[0], ch.velocity[1] - other.velocity[1], ch.velocity[2] - other.velocity[2]];
    if (Math.hypot(...rel) < 0.5) rel = [-local[0], -local[1], -local[2]];
    let dir = qrot(qi, rel); const l = Math.hypot(...dir) || 1; dir = [dir[0] / l, dir[1] / l, dir[2] / l];
    this.queue.push({ p: local, dir, speed: ground ? speed * 0.6 : speed });
  }

  /** Apply the crashes queued by the physics step (call every frame). */
  update(dt = 1 / 60) {
    while (this.queue.length) { const h = this.queue.shift()!; this.dent(h.p, h.dir, h.speed); }
    if (this.soft) this.stepSoft(dt);
    for (const p of this.panels) if (p.gone && p.body) { /* driven by physics */ }
  }

  /** The beams: the frame's own acceleration (braking, bumps) shakes them, and they ring after a hit until they settle. */
  private stepSoft(dt: number) {
    const sb = this.soft!, ch = this.car.chassis, v = ch.velocity as V3;
    let a: V3 | undefined;
    if (this.prevVel && dt > 0) {
      const al = qrot(qinv(ch.quaternion as Q), [(v[0] - this.prevVel[0]) / dt, (v[1] - this.prevVel[1]) / dt, (v[2] - this.prevVel[2]) / dt]), m = Math.hypot(al[0], al[1], al[2]);
      if (m > 14 && (sb.active || m > 60)) { const k = Math.min(1, 90 / m) * 0.2; a = [al[0] * k, al[1] * k, al[2] * k]; if (m > 60) sb.wake(0.8); }       // ordinary driving never wakes the lattice: only a real jolt does
    }
    this.prevVel = [v[0], v[1], v[2]];
    if (!sb.active) return;
    sb.step(dt, a);
    this.syncNodes();
  }

  private dent(p: V3, dir: V3, speed: number) {
    const depth = Math.min(this.opt.maxDent, this.opt.maxDent * (speed - this.opt.threshold * 0.5) / 40);
    if (depth <= 0.02) return;
    const R = 1.8 + depth * 1.8;
    this.hits++; this.depth += depth;
    if (this.soft) this.soft.impact(p, [-dir[0], -dir[1], -dir[2]], depth * 1.15, R);        // `dir` is the way the car was going: the metal is pushed back the other way
    else for (const pc of this.pieces) {
      if (pc.panel && this.panels.find((x) => x.name === pc.panel)?.gone) continue;
      this.deform(pc, p, dir, depth, R);
    }
    for (const pn of this.panels) {
      if (pn.gone) continue;
      const d = Math.hypot(p[0] - pn.centre[0], p[1] - pn.centre[1], p[2] - pn.centre[2]);
      const reach = R + Math.max(...pn.half) * 0.6;
      if (d > reach) continue;
      pn.damage += (depth / this.opt.maxDent) * (1 - d / reach) * 1.6 / this.opt.toughness;
      if (!this.soft) this.pose(pn);                 // with the soft body a panel bends with the car until it tears off
      if (pn.damage >= 1) this.tearOff(pn, dir, speed);
    }
    this.opt.onHit?.({ point: p, speed, total: this.depth });
  }

  private deform(pc: Piece, p: V3, dir: V3, depth: number, R: number) {
    const g = pc.mesh.geometry, n = g.vertexCount;
    const pos = Float32Array.from(g.positions), nor = Float32Array.from(g.normals), col = g.colors ? Uint8Array.from(g.colors) : null;
    const touched = new Uint8Array(n);
    let any = false;
    for (let i = 0; i < n; i++) {
      const x = pos[i * 3] + pc.offset[0], y = pos[i * 3 + 1] + pc.offset[1], z = pos[i * 3 + 2] + pc.offset[2];
      const d = Math.hypot(x - p[0], y - p[1], z - p[2]);
      if (d >= R) continue;
      const w = (1 - d / R) * (1 - d / R);
      const facing = Math.max(0.2, -(nor[i * 3] * dir[0] + nor[i * 3 + 1] * dir[1] + nor[i * 3 + 2] * dir[2]));
      const crumple = 0.7 + 0.6 * hash3(Math.round(x * 6), Math.round(y * 6), Math.round(z * 6));
      const s = depth * w * facing * crumple;
      pos[i * 3] += dir[0] * s; pos[i * 3 + 1] += dir[1] * s; pos[i * 3 + 2] += dir[2] * s;
      if (col) { const k = 1 - Math.min(0.55, 0.7 * w); col[i * 4] *= k; col[i * 4 + 1] *= k; col[i * 4 + 2] *= k; }
      touched[i] = 1; any = true;
    }
    if (!any) return;
    // normals of the dented area from the new triangles, blended with the old ones (so creases and flat panels keep their look)
    const acc = new Float32Array(n * 3), ix = g.indices;
    for (let t = 0; t + 2 < ix.length; t += 3) {
      const a = ix[t], b = ix[t + 1], c = ix[t + 2];
      if (!touched[a] && !touched[b] && !touched[c]) continue;
      const ux = pos[b * 3] - pos[a * 3], uy = pos[b * 3 + 1] - pos[a * 3 + 1], uz = pos[b * 3 + 2] - pos[a * 3 + 2];
      const vx = pos[c * 3] - pos[a * 3], vy = pos[c * 3 + 1] - pos[a * 3 + 1], vz = pos[c * 3 + 2] - pos[a * 3 + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const v of [a, b, c]) { acc[v * 3] += nx; acc[v * 3 + 1] += ny; acc[v * 3 + 2] += nz; }
    }
    for (let i = 0; i < n; i++) {
      if (!touched[i]) continue;
      const l = Math.hypot(acc[i * 3], acc[i * 3 + 1], acc[i * 3 + 2]);
      if (l < 1e-9) continue;
      let nx = nor[i * 3] * 0.45 + (acc[i * 3] / l) * 0.55, ny = nor[i * 3 + 1] * 0.45 + (acc[i * 3 + 1] / l) * 0.55, nz = nor[i * 3 + 2] * 0.45 + (acc[i * 3 + 2] / l) * 0.55;
      const m = Math.hypot(nx, ny, nz) || 1; nx /= m; ny /= m; nz /= m;
      nor[i * 3] = nx; nor[i * 3 + 1] = ny; nor[i * 3 + 2] = nz;
    }
    const ng = new Geometry({ positions: pos, normals: nor, uvs: g.uvs, colors: col ?? undefined, indices: g.indices });
    const old = pc.mesh.geometry;
    pc.mesh.geometry = ng;
    if (old !== this.original.get(pc.mesh)) old.dispose();
  }

  /** Swing a damaged panel open: the bonnet lifts at the front, doors swing out. */
  private pose(pn: Panel) {
    const s = Math.min(1, pn.damage);
    const ang = pn.kind === 'bonnet' ? -s * 1.0 : pn.kind === 'door' ? pn.side * s * 0.75 : 0;
    const h = ang / 2, sn = Math.sin(h), cs = Math.cos(h);
    pn.mesh.quaternion = pn.kind === 'bonnet' ? [sn, 0, 0, cs] : [0, sn, 0, cs];
  }

  private tearOff(pn: Panel, dir: V3, speed: number) {
    pn.gone = true; this.gone.push(pn.name);
    for (const sp of this.softParts) if (sp.panel === pn.name) { sp.mesh.skeleton = null; const og = this.original.get(sp.mesh); if (og) sp.mesh.geometry = og; }      // a loose panel is a rigid box again
    const ch = this.car.chassis, cq = ch.quaternion as Q, pq = pn.mesh.quaternion as Q;
    const worldQ = qmul(cq, pq);
    const pivot = qrot(cq, pn.mesh.position as V3);
    const centreOff = qrot(worldQ, [pn.centre[0] - pn.mesh.position[0], pn.centre[1] - pn.mesh.position[1], pn.centre[2] - pn.mesh.position[2]]);
    const pos: V3 = [ch.position[0] + pivot[0] + centreOff[0], ch.position[1] + pivot[1] + centreOff[1], ch.position[2] + pivot[2] + centreOff[2]];
    this.visual.body.remove(pn.mesh);
    this.scene?.add(pn.mesh);
    const wd = qrot(cq, dir);
    const kick = Math.min(12, speed * 0.25);
    const body = this.physics.addBody({
      shape: { type: 'box', half: pn.half }, mass: 2, position: pos, quaternion: worldQ, friction: 0.6, restitution: 0.15,
      velocity: [ch.velocity[0] + wd[0] * kick, ch.velocity[1] + wd[1] * kick + 3, ch.velocity[2] + wd[2] * kick],
      angularVelocity: [(Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6],
      mesh: pn.mesh, meshOffset: [pn.centre[0] - pn.mesh.position[0], pn.centre[1] - pn.mesh.position[1], pn.centre[2] - pn.mesh.position[2]],
    });
    pn.body = body; this.detached.push(body);
  }

  /** Back to factory: dents gone, panels back on (the car's physics body is untouched). */
  repair() {
    if (this.soft) {
      this.soft.repair(); this.syncNodes();
      for (const sp of this.softParts) { sp.mesh.geometry = sp.geo; sp.mesh.skeleton = sp.skeleton; }
    } else for (const [mesh, geo] of this.original) { const cur = mesh.geometry; if (cur !== geo) { mesh.geometry = geo; cur.dispose(); } }
    for (const b of this.detached) this.physics.removeBody(b);
    this.detached.length = 0;
    for (const p of this.panels) {
      if (p.gone) { this.scene?.remove?.(p.mesh); this.visual.body.add(p.mesh); }
      p.gone = false; p.body = null; p.damage = 0; p.mesh.quaternion = [0, 0, 0, 1];
      const r = this.visual.parts[p.name]; if (r) r.position = [...p.mesh.position] as V3;
    }
    this.gone.length = 0; this.hits = 0; this.depth = 0;
  }

  /** Stop listening, drop the loose panels and free the changed geometry. */
  dispose() {
    if (this.physics.onContact === this.mine) this.physics.onContact = this.prev;
    for (const b of this.detached) this.physics.removeBody(b);
    for (const p of this.panels) if (p.gone) this.scene?.remove?.(p.mesh);
    for (const [mesh, geo] of this.original) { const cur = mesh.geometry; if (cur !== geo) cur.dispose(); }
    for (const sp of this.softParts) { sp.mesh.skeleton = null; if (sp.mesh.geometry !== sp.geo) sp.geo.dispose(); }
    for (const nd of this.nodes) nd.parent?.remove(nd);
  }
}
