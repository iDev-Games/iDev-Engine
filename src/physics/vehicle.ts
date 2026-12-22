import { Geometry, boxGeometry, cylinderGeometry } from '../render/geometry';
import { Material } from '../render/material';
import { Mesh } from '../render/sceneMesh';
import { HingeJoint, type PhysicsWorld, type RigidBody } from './bodies';

type V3 = [number, number, number];
type Q = [number, number, number, number];

export interface VehicleOptions {
  /** Centre of the chassis at spawn (default [0, wheelRadius + 0.3 + chassis half height, 0]); y is lifted to rest on the ground when omitted. */
  position?: V3;
  /** Yaw in radians; 0 faces +Z (default 0). */
  heading?: number;
  /** Half extents of the chassis box in cells (default [1.8, 0.55, 3.6]). */
  chassisHalf?: V3;
  /** Wheel radius in cells (default 0.9). */
  wheelRadius?: number;
  /** Chassis mass (default 40). Wheels weigh 3 each. */
  mass?: number;
  /** Which wheels the engine turns (default 'all'). */
  drive?: 'front' | 'rear' | 'all';
  /** Steering lock of the front wheels in radians (default 0.5). */
  maxSteer?: number;
  /** Engine torque per driven wheel (default 700). Traction (wheel friction x weight) is usually what limits acceleration. */
  engineTorque?: number;
  /** Top speed in cells per second (default 45 = 22 m/s). */
  maxSpeed?: number;
  /** Brake torque per wheel (default 900). */
  brakeTorque?: number;
  /** Suspension: a sprung trailing arm per wheel (a hinge with a torsion spring and bump stops). `false` = rigid axles. Defaults: stiffness 2800, damping 260, travel 0.45 rad. */
  suspension?: { stiffness?: number; damping?: number; travel?: number } | false;
  /** Tyre friction (default 1.6). */
  grip?: number;
  /** Body colour as 0xRRGGBB (default red). */
  color?: number;
}

/** A car-style vehicle built from ordinary rigid bodies and hinge motors: a chassis, four sphere wheels, steering knuckles on the front pair. @experimental */
export class Vehicle {
  readonly chassis: RigidBody;
  /** Front-left, front-right, rear-left, rear-right (left = +X when facing +Z). */
  readonly wheels: RigidBody[] = [];
  readonly wheelRadius: number;
  /** Throttle -1 (reverse) .. 1, steer -1 (left) .. 1 (right), brake 0..1: set by `drive`. */
  throttle = 0; steer = 0; brake = 0;
  private readonly drives: HingeJoint[] = [];
  private readonly steers: HingeJoint[] = [];
  /** The suspension hinges (empty when `suspension: false`): `arms[i].angle` is the travel of wheel i in radians. */
  readonly arms: HingeJoint[] = [];
  private readonly all: RigidBody[] = [];
  private readonly meshes: Mesh[] = [];
  private readonly opt: Required<Pick<VehicleOptions, 'maxSteer' | 'engineTorque' | 'maxSpeed' | 'brakeTorque'>>;
  private readonly driven: boolean[];

  /**
   * Build the vehicle in `physics`. Pass `scene` (`engine.scene`) to also create and add its meshes (a body, a cabin and four spoked wheels
   * that visibly turn and steer), or `null` for a mesh-free simulation.
   */
  constructor(readonly physics: PhysicsWorld, scene: { add(m: Mesh): unknown } | null, o: VehicleOptions = {}) {
    const half = o.chassisHalf ?? [1.8, 0.55, 3.6];
    const R = this.wheelRadius = o.wheelRadius ?? 0.9;
    const mass = o.mass ?? 40;
    const grip = o.grip ?? 1.6;
    this.opt = { maxSteer: o.maxSteer ?? 0.5, engineTorque: o.engineTorque ?? 700, maxSpeed: o.maxSpeed ?? 45, brakeTorque: o.brakeTorque ?? 900 };
    const drive = o.drive ?? 'all';
    this.driven = [drive !== 'rear', drive !== 'rear', drive !== 'front', drive !== 'front'];
    physics.iterations = Math.max(physics.iterations, 16);          // chains of hinges between light and heavy bodies need more passes
    const drop = 0.25;                                              // wheel centres sit this far below the chassis centre
    const heading = o.heading ?? 0;
    const q: Q = [0, Math.sin(heading / 2), 0, Math.cos(heading / 2)];
    const pos: V3 = o.position ?? [0, R + drop, 0];
    const world = (l: V3): V3 => { const r = rotY(heading, l); return [pos[0] + r[0], pos[1] + r[1], pos[2] + r[2]]; };

    const bodyMat = new Material({ color: o.color ?? 0xb02a22, roughness: 0.45, metalness: 0.5 });
    const glassMat = new Material({ color: 0x1b2430, roughness: 0.15, metalness: 0.2 });
    const mk = (g: Geometry, m: Material) => { const me = new Mesh(g, m); scene?.add(me); if (scene) this.meshes.push(me); return scene ? me : undefined; };

    const chassisMesh = mk(boxGeometry(half[0] * 2, half[1] * 2, half[2] * 2), bodyMat);
    if (chassisMesh) {
      const cabin = new Mesh(boxGeometry(half[0] * 1.7, half[1] * 1.1, half[2] * 0.9), glassMat);
      cabin.position = [0, half[1] + half[1] * 0.55, -half[2] * 0.12];
      chassisMesh.add(cabin);
    }
    // wheels and the chassis must not collide with each other (group 2 = chassis, 4 = wheel, knuckles collide with nothing)
    this.chassis = physics.addBody({
      shape: { type: 'box', half }, mass, position: pos, quaternion: q, friction: 0.5, canSleep: false,
      group: 2, mask: 0xffff & ~4, pushParticles: true, mesh: chassisMesh, linearDamping: 0.002, angularDamping: 0.02,
    });
    this.all.push(this.chassis);

    const wx = half[0] + 0.5, wz = half[2] * 0.68;
    const spots: V3[] = [[wx, -drop, wz], [-wx, -drop, wz], [wx, -drop, -wz], [-wx, -drop, -wz]];
    const wheelGeo = spokedWheel(R, 0.7);
    const tyre = new Material({ color: 0xffffff, roughness: 0.7, metalness: 0.1 });
    const sus = o.suspension === false ? null : { stiffness: o.suspension?.stiffness ?? 2800, damping: o.suspension?.damping ?? 260, travel: o.suspension?.travel ?? 0.45 };
    const armLen = 1.5;
    for (let i = 0; i < 4; i++) {
      const wmesh = mk(wheelGeo, tyre);
      const wp = world(spots[i]);
      const wheel = physics.addBody({
        shape: { type: 'sphere', radius: R }, mass: 3, position: wp, quaternion: q, friction: grip, canSleep: false,
        group: 4, mask: 0xffff & ~2, pushParticles: true, mesh: wmesh, angularDamping: 0,
      });
      this.wheels.push(wheel); this.all.push(wheel);
      const front = i < 2;
      let parent: RigidBody = this.chassis, anchorOnParent: V3 = spots[i];
      if (sus) {
        // trailing arm: a light body at the wheel, hinged to the chassis `armLen` cells inboard along Z, held up by a torsion spring
        const dz = (front ? -1 : 1) * armLen;
        const arm = physics.addBody({ shape: { type: 'sphere', radius: 0.8 }, mass: 8, position: wp, quaternion: q, group: 8, mask: 0, canSleep: false });
        this.all.push(arm);
        const hinge = physics.addJoint(new HingeJoint(arm, this.chassis, [0, 0, dz], [spots[i][0], spots[i][1], spots[i][2] + dz], [1, 0, 0], [1, 0, 0], [-sus.travel, sus.travel]));
        hinge.alignBeta = 0.6;
        hinge.spring = { stiffness: sus.stiffness, damping: sus.damping };
        this.arms.push(hinge);
        parent = arm; anchorOnParent = [0, 0, 0];
      }
      if (front) {
        const knuckle = physics.addBody({ shape: { type: 'sphere', radius: 0.8 }, mass: 8, position: wp, quaternion: q, group: 8, mask: 0, canSleep: false });
        this.all.push(knuckle);
        const steer = physics.addJoint(new HingeJoint(knuckle, parent, [0, 0, 0], anchorOnParent, [0, 1, 0], [0, 1, 0]));
        steer.motor = { speed: 0, maxTorque: 1e5 };
        steer.alignBeta = 0.6;
        steer.limits = [-this.opt.maxSteer, this.opt.maxSteer];   // a hard stop: the tyres can never push the wheel past full lock
        this.steers.push(steer);
        parent = knuckle; anchorOnParent = [0, 0, 0];
      }
      const axle = physics.addJoint(new HingeJoint(wheel, parent, [0, 0, 0], anchorOnParent, [1, 0, 0], [1, 0, 0]));
      axle.motor = { speed: 0, maxTorque: 0 };
      axle.alignBeta = 0.6;
      this.drives.push(axle);
    }
  }

  /** Forward speed in cells per second (negative when reversing). */
  get speed(): number {
    const f = rotQ(this.chassis.quaternion as Q, [0, 0, 1]);
    const v = this.chassis.velocity;
    return v[0] * f[0] + v[1] * f[1] + v[2] * f[2];
  }

  /** Set the controls (call every frame, before the physics step): `throttle` -1..1, `steer` -1 (left) .. 1 (right), `brake` 0..1. */
  drive(throttle: number, steer: number, brake = 0) {
    this.throttle = Math.max(-1, Math.min(1, throttle));
    this.steer = Math.max(-1, Math.min(1, steer));
    this.brake = Math.max(0, Math.min(1, brake));
    const { maxSteer, engineTorque, maxSpeed, brakeTorque } = this.opt;
    const lock = maxSteer / (1 + Math.abs(this.speed) / 25);            // less lock at speed, like a real car
    const target = -this.steer * lock;                                // positive hinge angle = a left turn
    for (const s of this.steers) s.motor = { speed: Math.max(-6, Math.min(6, 10 * (target - s.angle))), maxTorque: 1e5 };
    for (let i = 0; i < 4; i++) {
      const j = this.drives[i];
      if (this.brake > 0) j.motor = { speed: 0, maxTorque: brakeTorque * this.brake };
      else if (this.throttle !== 0 && this.driven[i]) j.motor = { speed: this.throttle * maxSpeed / this.wheelRadius, maxTorque: engineTorque * Math.abs(this.throttle) };
      else j.motor = { speed: 0, maxTorque: 15 };                    // rolling resistance
    }
  }

  /** Remove the bodies, joints and meshes from the world. */
  dispose(scene?: { remove?(m: Mesh): unknown } | null) {
    for (const b of this.all) this.physics.removeBody(b);
    for (const m of this.meshes) scene?.remove?.(m);
  }
}

function rotY(a: number, v: V3): V3 { const c = Math.cos(a), s = Math.sin(a); return [c * v[0] + s * v[2], v[1], -s * v[0] + c * v[2]]; }
function rotQ(q: Q, v: V3): V3 {
  const [x, y, z, w] = q, tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

/** A tyre (dark cylinder along X) with a light three-spoke hub on each face, so the spin is visible. */
function spokedWheel(R: number, width: number): Geometry {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], col: number[] = [], idx: number[] = [];
  const add = (g: Geometry, rgb: [number, number, number], rot: (p: V3) => V3) => {
    const base = pos.length / 3;
    for (let i = 0; i < g.vertexCount; i++) {
      const p = rot([g.positions[i * 3], g.positions[i * 3 + 1], g.positions[i * 3 + 2]]), n = rot([g.normals[i * 3], g.normals[i * 3 + 1], g.normals[i * 3 + 2]]);
      pos.push(...p); nor.push(...n); uv.push(g.uvs[i * 2], g.uvs[i * 2 + 1]); col.push(rgb[0], rgb[1], rgb[2], 255);
    }
    for (const k of g.indices) idx.push(base + k);
  };
  const toX = (p: V3): V3 => [-p[1], p[0], p[2]];                    // rotate the cylinder's Y axis onto X
  add(cylinderGeometry(R, R, width, 28), [28, 28, 32], toX);
  const keep = (p: V3): V3 => p;
  const t = R * 0.14;
  for (let k = 0; k < 3; k++) {
    const a = (k * Math.PI) / 3, c = Math.cos(a), s = Math.sin(a);
    add(boxGeometry(width * 1.04, R * 1.6, t), [205, 208, 214], (p) => { const r = keep(p); return [r[0], r[1] * c - r[2] * s, r[1] * s + r[2] * c]; });
  }
  return new Geometry({ positions: pos, normals: nor, uvs: uv, colors: col, indices: idx });
}
