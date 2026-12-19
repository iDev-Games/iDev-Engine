import type { OrbitCamera } from '../render/camera';
import type { FluidRenderer } from '../render/fluidRenderer';
import { PoseProbe, SoftMesh } from '../render/softMesh';
import { buildRestModel, placeParts, transformMesh, type Vec3 } from '../modeling/model';
import { truckModel, wheelModel } from '../modeling/vehicles';
import type { ParticleWorld } from '../physics/particles';

export type CamMode = 'orbit' | 'chase' | 'cockpit';

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => mul(a, 1 / (Math.hypot(a[0], a[1], a[2]) || 1));

/**
 * The visible vehicle: a skinned render mesh for the body and one per wheel, bound to the invisible physics nodes, plus the
 * camera modes that follow it (orbit = free, chase = behind, cockpit = first person). Everything reads the live GPU physics.
 */
export class VehicleRig {
  mode: CamMode = 'orbit';
  readonly meshes: SoftMesh[] = [];
  probe?: PoseProbe;
  private smoothEye: Vec3 | null = null;
  private smoothTarget: Vec3 | null = null;

  private constructor(private world: ParticleWorld, private fluid: FluidRenderer, private camera: OrbitCamera) {}

  static async create(device: GPUDevice, world: ParticleWorld, fluid: FluidRenderer, camera: OrbitCamera): Promise<VehicleRig | null> {
    const v = world.crashVox;
    if (!v) return null;
    const rig = new VehicleRig(world, fluid, camera);
    const bufs = world.softBuffers;
    const rest = (id: number): Vec3 => [v.x[id] + 0.5, v.y[id] + 0.5, v.z[id] + 0.5];
    if (world.dropInfo) {
      // Model-drop scene: the model's own rest-pose mesh, skinned onto the nodes voxelised from it.
      const d = world.dropInfo;
      const ids: number[] = [];
      for (let i = v.barrier; i < v.barrier + v.body; i++) ids.push(i);
      const mesh = transformMesh(buildRestModel(d.def), d.scale, d.origin);
      rig.meshes.push(await SoftMesh.create(device, bufs, mesh, { kind: 'skin', ids, rest }, 'dropModel'));
      fluid.softMeshes.length = 0;
      fluid.softMeshes.push(...rig.meshes);
      return rig;
    }
    const X0 = v.vehicle.x0 + 2, Z0 = v.vehicle.z0;
    const bodyIds: number[] = [];
    for (let i = v.barrier; i < v.barrier + v.body; i++) bodyIds.push(i);
    rig.meshes.push(await SoftMesh.create(device, bufs, truckModel(X0, Z0), { kind: 'skin', ids: bodyIds, rest }, 'truck'));
    for (let w = 0; w < v.wheelSpecs.length; w++) {
      const spec = v.wheelSpecs[w];
      const model = wheelModel();
      model.parts = placeParts(model.parts, spec.center);
      const bind = world.driveMode ? { kind: 'rigid' as const, body: w, center: spec.center } : { kind: 'skin' as const, ids: spec.ids, rest };
      rig.meshes.push(await SoftMesh.create(device, bufs, model, bind, `wheel${w}`));
    }
    // Reference particles at the four roof corners of the cab (for the camera pose).
    const near = (p: Vec3): number => {
      let best = v.barrier, bd = 1e9;
      for (let i = v.barrier; i < v.barrier + v.body; i++) {
        const d = (v.x[i] + 0.5 - p[0]) ** 2 + (v.y[i] + 0.5 - p[1]) ** 2 + (v.z[i] + 0.5 - p[2]) ** 2;
        if (d < bd) { bd = d; best = i; }
      }
      return best;
    };
    // order: front-left, front-right, rear-left, rear-right (left = low x, front = high z)
    const ref = [[1.5, 12.5, 18.5], [10.5, 12.5, 18.5], [1.5, 12.5, 11.5], [10.5, 12.5, 11.5]].map((p) => near([X0 + p[0], p[1], Z0 + p[2]]));
    rig.probe = new PoseProbe(device, bufs, ref);
    await rig.probe.ready;
    fluid.softMeshes.length = 0;
    fluid.softMeshes.push(...rig.meshes);
    return rig;
  }

  cycle() {
    this.setMode(this.mode === 'orbit' ? 'chase' : this.mode === 'chase' ? 'cockpit' : 'orbit');
  }
  setMode(m: CamMode) {
    this.mode = this.probe ? m : 'orbit';
    m = this.mode;
    this.smoothEye = null;
    this.smoothTarget = null;
    this.camera.lookYaw = 0;
    this.camera.lookPitch = 0;
    this.fluid.cockpit = m === 'cockpit';
    if (m === 'orbit') this.camera.override = null;
  }
  toggleNodes() { this.fluid.showNodes = !this.fluid.showNodes; return this.fluid.showNodes; }

  /** Call once per frame before rendering. */
  update() {
    if (this.mode === 'orbit' || !this.probe) return;
    const p = this.probe.latest;
    if (!p) return;
    // A few frames old: carry the pose forward with the measured velocity (sim seconds per real second = time scale).
    const lag = 3 / 60 * this.world.settings.timeScale;
    const pts = p.pts.map((q) => add(q, mul(p.vel, lag)));
    const mid = (a: Vec3, b: Vec3): Vec3 => mul(add(a, b), 0.5);
    const frontMid = mid(pts[0], pts[1]), rearMid = mid(pts[2], pts[3]);
    const f = norm(sub(frontMid, rearMid));
    const rightV = norm(sub(mid(pts[1], pts[3]), mid(pts[0], pts[2])));
    const up = norm(cross(f, rightV));
    const r = norm(cross(up, f));
    const c = mul(add(frontMid, rearMid), 0.5);
    let eye: Vec3, target: Vec3;
    if (this.mode === 'cockpit') {
      eye = add(add(add(c, mul(up, -3.0)), mul(f, -1.0)), mul(r, -2.8));
      // head look: yaw about the vehicle's up, pitch about its right
      const cy = Math.cos(this.camera.lookYaw), sy = Math.sin(this.camera.lookYaw);
      const cp = Math.cos(this.camera.lookPitch), sp = Math.sin(this.camera.lookPitch);
      const flat = add(mul(f, cy), mul(r, sy));
      const dir = add(mul(flat, cp), mul(up, sp));
      target = add(eye, mul(dir, 40));
      this.camera.override = { eye, target, fov: (78 * Math.PI) / 180, near: 0.3 };
    } else {
      const wantEye = add(add(c, mul(f, -26)), mul(up, 9));
      const wantTarget = add(add(c, mul(f, 8)), mul(up, 2));
      this.smoothEye = this.smoothEye ? add(mul(this.smoothEye, 0.85), mul(wantEye, 0.15)) : wantEye;
      this.smoothTarget = this.smoothTarget ? add(mul(this.smoothTarget, 0.85), mul(wantTarget, 0.15)) : wantTarget;
      eye = this.smoothEye; target = this.smoothTarget;
      this.camera.override = { eye, target, fov: (60 * Math.PI) / 180, near: 0.5 };
    }
  }
}