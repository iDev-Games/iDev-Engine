import type { OrbitCamera } from '../render/camera';
import type { FluidRenderer } from '../render/fluidRenderer';
import { SoftMesh } from '../render/softMesh';
import { buildRestModel, transformMesh, type Vec3 } from '../modeling/model';
import type { ParticleWorld } from '../physics/particles';

/**
 * The visible body of the MODEL-DROP scene (`?scene=model&unit=legionary&scale=3`): any model voxelised into a deformable body of bonded particles, with the model's own rest-pose mesh skinned
 * onto the nodes it was made from (`SoftMesh`). (The truck crash scene this was made for is gone: the car of the world demo is a soft body now, see `CarDamage`.)
 */
export class VehicleRig {
  readonly meshes: SoftMesh[] = [];
  private constructor(private fluid: FluidRenderer) {}

  static async create(device: GPUDevice, world: ParticleWorld, fluid: FluidRenderer, _camera?: OrbitCamera): Promise<VehicleRig | null> {
    const v = world.crashVox, d = world.dropInfo;
    if (!v || !d) return null;
    const rig = new VehicleRig(fluid);
    const rest = (id: number): Vec3 => [v.x[id] + 0.5, v.y[id] + 0.5, v.z[id] + 0.5];
    const ids: number[] = [];
    for (let i = v.barrier; i < v.barrier + v.body; i++) ids.push(i);
    const mesh = transformMesh(buildRestModel(d.def), d.scale, d.origin);
    rig.meshes.push(await SoftMesh.create(device, world.softBuffers, mesh, { kind: 'skin', ids, rest }, 'dropModel'));
    fluid.softMeshes.length = 0;
    fluid.softMeshes.push(...rig.meshes);
    return rig;
  }

  /** Show or hide the physics nodes (cubes) under the mesh. */
  toggleNodes() { this.fluid.showNodes = !this.fluid.showNodes; return this.fluid.showNodes; }
}
