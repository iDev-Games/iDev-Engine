import { Material } from '../render/material';
import { meshesFromModel } from '../render/modelMeshes';
import { eulerQuat } from '../render/rigAnim';
import { Group, type Mesh, type Scene } from '../render/sceneMesh';
import type { ModelDef } from '../modeling/model';
import { lowPolyDeer, lowPolyRabbit, lowPolyBird, lowPolyDuck } from '../modeling/lowpolyLife';
import { Animal, poseDeer, poseRabbit, poseBird, poseDuck, type AnimalEnv, type Pose, type Species } from './life';

/** Options of `makeRig`. */
export interface MakeRigOptions {
  /** Joint that is the root of the model (default: the model's first joint, usually 'root' or 'body' or 'pelvis'). */
  root?: string;
  /** Uniform scale of the whole rig (default 1). */
  scale?: number;
  /** One skinned mesh per material instead of one mesh per joint (people; needs bind weights, costs nothing extra to pose). Default false. */
  skinned?: boolean;
  /** A `Material` per part kind (the first word of the part name before the dot). Default: one white `paint` material, so the part colours show. */
  materials?: Record<string, Material>;
  /** Add the rig to this scene now (`engine.scene`). Leave out to add `rig.group` yourself. */
  scene?: Scene;
  /** Meshes cast shadows (default true). */
  castShadow?: boolean;
}

/** A jointed model ready to place and pose: `rig.place(x, y, z, heading)`, `rig.pose({ head: [0.2, 0, 0] })`. */
export interface Rig {
  /** Everything: move, rotate or scale this, or `scene.add` it. */
  group: Group;
  /** Every joint's node by name (rotate `node.quaternion`; it is a `Mesh` only because it carries a transform). */
  nodes: Record<string, Mesh>;
  /** Name of the root joint. */
  root: string;
  /** Put the rig at a position, turn it to `heading` (radians about Y; 0 faces +Z) and show or hide it. */
  place(x: number, y: number, z: number, heading?: number, visible?: boolean): void;
  /** Set joint rotations from a `Pose` (joint name to Euler angles x, y, z in radians, as the `pose*` functions return). Joints not named keep their last rotation. `_y` / `_bob` entries lift the root. */
  pose(p: Pose): void;
  /** Take the rig out of the scene it was added to. */
  remove(): void;
}

const yawQ = (a: number): [number, number, number, number] => [0, Math.sin(a / 2), 0, Math.cos(a / 2)];

/**
 * One call from a `ModelDef` (a `lowPoly*` model or your own) to something you can put in the world and animate: builds the joint hierarchy, a group, shadows and
 * the helpers to place and pose it. Works for animals, people and any jointed prop. @experimental
 *
 * ```ts
 * const rig = makeRig(lowPolyDeer(), { scene: engine.scene });
 * rig.place(10, terrain.heightAt(10, 4), 4, Math.PI / 2);
 * engine.onFrame((dt, t) => rig.pose(poseDeer(t, 0.6, 'walk', t)));
 * ```
 */
export function makeRig(def: ModelDef, o: MakeRigOptions = {}): Rig {
  const root = o.root ?? def.joints[0].name;
  const materials = o.materials ?? { paint: new Material({ color: 0xffffff, roughness: 0.85 }) };
  const vis = meshesFromModel(def, { materials, nested: true, skinned: o.skinned ?? false, root });
  const group = new Group();
  const nodes = vis.nodes!;
  group.add(vis.body);
  const s = o.scale ?? 1;
  group.scale = [s, s, s];
  if (o.castShadow !== false) for (const m of Object.values(nodes)) m.castShadow = true;
  const base: Record<string, [number, number, number]> = {};
  for (const [k, m] of Object.entries(nodes)) base[k] = [m.position[0], m.position[1], m.position[2]];
  let scene: Scene | undefined = o.scene;
  scene?.add(group);
  return {
    group, nodes, root,
    place(x, y, z, heading = 0, visible = true) { group.position = [x, y, z]; group.quaternion = yawQ(heading); group.visible = visible; },
    pose(p) {
      for (const [k, v] of Object.entries(p)) { if (k.startsWith('_')) continue; const n = nodes[k]; if (n) n.quaternion = eulerQuat(v[0], v[1], v[2]); }
      const r = nodes[root], b = base[root];
      r.position = [b[0], b[1] + (p._bob?.[0] ?? 0) + (p._y?.[0] ?? 0), b[2]];
    },
    remove() { scene?.remove(group); scene = undefined; },
  };
}

/** Options of `spawnAnimal`. */
export interface SpawnAnimalOptions {
  /** Seed: picks the look (antlers, colour) and the wandering. Default 1. */
  seed?: number;
  /** A bird flock's centre and radius, or a duck's lake centre and radius (birds and ducks need one; default: where they were spawned). */
  anchor?: { x: number; z: number; r?: number };
  /** A herd's leader: followers loosely follow its `animal`. */
  leader?: Animal;
  /** Add to this scene (`engine.scene`). */
  scene?: Scene;
  /** Scale of the model (deer vary a little by seed by default). */
  scale?: number;
}

/** A living animal: `update` every frame; its logic is `animal`, what you see is `rig`. */
export interface AnimalActor {
  animal: Animal;
  rig: Rig;
  /** Advance the animal by `dt` seconds in `env` (the ground height, water depth, things to flee from, the hour) and move and pose the rig. `time` (seconds) drives idle motion. */
  update(dt: number, env: AnimalEnv, time?: number): void;
  remove(): void;
}

/**
 * A walking, grazing, fleeing animal in one call: the model for the species (`deer`, `rabbit`, `bird`, `duck`), its rig, its behaviour (`Animal`) and the posing, all wired.
 * Call `actor.update(dt, env)` every frame with `env = { ground, water, threats, hour }`. @experimental
 *
 * ```ts
 * const deer = spawnAnimal('deer', 20, 30, { scene: engine.scene });
 * const env = { ground: (x, z) => terrain.heightAt(x, z), water: () => 0, threats: [], hour: 12 };
 * engine.onFrame((dt) => deer.update(dt, env));
 * ```
 */
export function spawnAnimal(species: Species, x: number, z: number, o: SpawnAnimalOptions = {}): AnimalActor {
  const seed = o.seed ?? 1;
  const anchor = o.anchor ?? (species === 'bird' || species === 'duck' ? { x, z, r: species === 'bird' ? 40 : 20 } : null);
  const animal = new Animal(species, seed, x, z, anchor, o.leader ?? null);
  const def = species === 'deer' ? lowPolyDeer({ antlers: seed % 3 === 0 })
    : species === 'rabbit' ? lowPolyRabbit({ tone: [0x8a7258, 0x9a8a78, 0x6a5a48][seed % 3] })
    : species === 'bird' ? lowPolyBird({ tone: [0x3a3630, 0x5a4a3a, 0x2a3040][seed % 3] })
    : lowPolyDuck({ drake: seed % 2 === 0 });
  const rig = makeRig(def, { root: 'body', scale: o.scale ?? (species === 'deer' ? 0.95 + (seed % 5) * 0.03 : 1), scene: o.scene });
  const poseOf = (t: number): Pose => species === 'deer' ? poseDeer(animal.cycle, animal.speed01, animal.state, t * 5 + seed)
    : species === 'rabbit' ? poseRabbit(animal.cycle, animal.speed01, animal.state, t + seed)
    : species === 'bird' ? poseBird(animal.cycle, animal.speed01, animal.state, t)
    : poseDuck(animal.cycle, animal.speed01, animal.state, t + seed);
  let clock = 0;
  return {
    animal, rig,
    update(dt, env, time) {
      clock = time ?? clock + dt;
      animal.update(dt, env);
      rig.place(animal.x, species === 'duck' ? animal.alt : animal.y, animal.z, animal.heading);
      rig.pose(poseOf(clock));
    },
    remove() { rig.remove(); },
  };
}
