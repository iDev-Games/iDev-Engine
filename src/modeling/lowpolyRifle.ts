import type { JointDef, ModelDef, Part, Vec3 } from './model';
import { scaleModel } from './person';

/**
 * A worked example of a SMALL, HELD model: a bolt-action rifle in about 25 parts, written to be copied and changed.
 *
 * Things to copy from it:
 *  - **The origin is the grip.** Hold the rifle by putting the model's root joint on a hand socket: `socket(person.nodes, 'handR').add(rifle.body)`. The barrel points down +Z, up is +Y.
 *  - **Joints you can animate or attach to:** `muzzle` (where bullets and flashes start: put an `Effects` burst or a `WorldQuery.cast` there), `bolt` (slide it back along -Z to cycle),
 *    `mag`, `sight`, `handguard` (a second hand grips here: `solveTwoBone(nodes, 'armL_u', 'armL_l', 'offhand', world position of this joint)`).
 *  - **Material kinds are the first word of the part name** (`steel.barrel`, `wood.stock`, `rubber.pad`): `meshesFromModel(def, { materials: { steel, wood, rubber } })` gives each its own PBR material.
 *  - **Parts are boxes, cylinders and wedges with a position and a size in cells (1 cell = 0.5 m).** Check it with `npm run ai -- inspect --unit lowpoly-rifle --parts`.
 * @experimental
 */
export const RIFLE_JOINTS: JointDef[] = [
  { name: 'root', offset: [0, 0, 0] },                      // the grip
  { name: 'bolt', parent: 'root', offset: [0, 0.2, 0.15] },
  { name: 'mag', parent: 'root', offset: [0, 0.1, 0.55] },
  { name: 'handguard', parent: 'root', offset: [0, 0.1, 1.05] },
  { name: 'sight', parent: 'root', offset: [0, 0.31, 0.95] },
  { name: 'muzzle', parent: 'root', offset: [0, 0.22, 2.35] },
];

const STEEL = 0x2b2d31, STEEL2 = 0x3a3d42, WOOD = 0x6b4426, WOOD2 = 0x553519, RUBBER = 0x141414, BRASS = 0xb08d3c;
const part = (name: string, shape: Part['shape'], size: Vec3, pos: Vec3, joint: string, color: number, extra: Partial<Part> = {}): Part =>
  ({ name, shape, size, pos, joint, color, rough: color === WOOD || color === WOOD2 ? 0.7 : 0.4, metal: color === WOOD || color === WOOD2 || color === RUBBER ? 0 : 0.85, segments: 10, physics: false, ...extra });
const along = Math.PI / 2;   // cylinders stand along Y; turning them about X lays them along Z

/** `scale` 1 = 1.75 m long; the default 0.65 is a 1.1 m rifle (1 cell = 0.5 m). */
export function lowPolyRifle(scale = 0.65): ModelDef {
  return scaleModel({
    name: 'lowpoly-rifle',
    joints: RIFLE_JOINTS,
    parts: [
      // stock and grip (wood)
      part('wood.stock', 'box', [0.2, 0.42, 1.05], [0, 0.05, -0.62], 'root', WOOD),
      part('wood.grip', 'box', [0.19, 0.5, 0.2], [0, -0.14, 0.0], 'root', WOOD, { rot: [0.3, 0, 0] }),
      part('rubber.buttPad', 'box', [0.23, 0.46, 0.06], [0, 0.04, -1.17], 'root', RUBBER),
      part('wood.cheekRest', 'box', [0.16, 0.1, 0.5], [0, 0.3, -0.62], 'root', WOOD2),
      // receiver, trigger and guard (steel)
      part('steel.receiver', 'box', [0.24, 0.28, 0.9], [0, 0.2, 0.2], 'root', STEEL),
      part('steel.triggerGuard', 'box', [0.06, 0.05, 0.4], [0, -0.1, 0.18], 'root', STEEL2),
      part('steel.trigger', 'box', [0.04, 0.14, 0.04], [0, -0.04, 0.12], 'root', STEEL2, { rot: [0.25, 0, 0] }),
      // bolt: slides along z
      part('steel.boltBody', 'cylinder', [0.1, 0.6, 0.1], [0, 0, 0], 'bolt', STEEL2, { rot: [along, 0, 0] }),
      part('steel.boltHandle', 'cylinder', [0.05, 0.3, 0.05], [-0.17, -0.02, -0.1], 'bolt', STEEL2, { rot: [0, 0, -(along - 0.4)] }),
      part('steel.boltKnob', 'sphere', [0.11, 0.11, 0.11], [-0.3, -0.1, -0.1], 'bolt', STEEL2),
      // magazine
      part('steel.magazine', 'box', [0.2, 0.1, 0.5], [0, -0.1, 0], 'mag', STEEL2),
      part('steel.magFloor', 'box', [0.22, 0.04, 0.54], [0, -0.17, 0], 'mag', STEEL),
      // barrel and fore-end
      part('steel.barrel', 'cylinder', [0.12, 1.5, 0.12], [0, 0.22, 1.55], 'root', STEEL, { rot: [along, 0, 0] }),
      part('wood.foreEnd', 'box', [0.22, 0.2, 0.95], [0, 0.02, 0.05], 'handguard', WOOD),
      part('steel.bandRear', 'box', [0.25, 0.23, 0.05], [0, 0.02, -0.4], 'handguard', STEEL2),
      part('steel.bandFront', 'box', [0.25, 0.23, 0.05], [0, 0.02, 0.4], 'handguard', STEEL2),
      part('steel.muzzleCrown', 'cylinder', [0.17, 0.12, 0.17], [0, 0, 0], 'muzzle', STEEL2, { rot: [along, 0, 0] }),
      // sights
      part('steel.frontSightBase', 'box', [0.08, 0.06, 0.12], [0, 0.31, 2.2], 'root', STEEL),
      part('steel.frontSightBlade', 'box', [0.025, 0.1, 0.04], [0, 0.38, 2.2], 'root', STEEL2),
      part('steel.rearSightBase', 'box', [0.16, 0.05, 0.16], [0, 0, 0], 'sight', STEEL2),
      part('steel.rearSightLeaf', 'wedge', [0.14, 0.12, 0.05], [0, 0.08, 0], 'sight', STEEL),
      // a round in the chamber catches the light
      part('brass.casing', 'cylinder', [0.05, 0.2, 0.05], [0, 0, 0.05], 'bolt', BRASS, { rot: [along, 0, 0], metal: 0.9, rough: 0.3 }),
    ],
  }, [scale, scale, scale]);
}
