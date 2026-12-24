import { personLook, type PersonOptions } from '../modeling/person';
import { Group, Mesh, type Object3D } from './sceneMesh';
import { geometryFromModel } from './geometry';
import type { ModelDef } from '../modeling/model';

/**
 * Dressing and equipping a CPU rig (`meshesFromModel(def, { nested: true, ... })`, the people and animals of the world): swap colours at runtime and hang things on
 * hands and backs. No rebuild (a rebuild of a person costs about 20 ms; a recolour is a few hundred microseconds).
 * @experimental
 */

type V3 = [number, number, number];
type Q4 = [number, number, number, number];

/**
 * Swap exact vertex colours in every mesh under `root`: `{ 0xaa2222: 0x2a5d34 }` turns every vertex of colour 0xaa2222 into 0x2a5d34 (all swaps are read from the OLD colour, so
 * two colours can trade places). Part colours are vertex colours in a model, so this is how a coat, trousers or a skin tone changes. Returns the number of vertices changed.
 * Geometries are touched, so the renderer uploads them again. Only meshes with their own geometry should be recoloured (a rig made by `meshesFromModel` has).
 */
export function recolor(root: Object3D, swaps: Record<number, number> | Map<number, number>): number {
  const map = swaps instanceof Map ? swaps : new Map(Object.entries(swaps).map(([k, v]) => [Number(k), v] as [number, number]));
  if (!map.size) return 0;
  let changed = 0;
  const walk = (o: Object3D) => {
    if (o instanceof Mesh && o.geometry.colors) {
      const c = o.geometry.colors;
      let hit = false;
      for (let i = 0; i < c.length; i += 4) {
        const to = map.get((c[i] << 16) | (c[i + 1] << 8) | c[i + 2]);
        if (to === undefined) continue;
        c[i] = (to >> 16) & 255; c[i + 1] = (to >> 8) & 255; c[i + 2] = to & 255; changed++; hit = true;
      }
      if (hit) o.geometry.touch();
    }
    for (const ch of o.children) walk(ch);
  };
  walk(root);
  return changed;
}

/**
 * Change what a `lowPolyPerson` wears: `dressPerson(rig.body, { seed: 7 }, { coat: 0x2a5d34, pants: 0x222222 })`. `was` is how the person was BUILT (the same seed and options you gave
 * `lowPolyPerson`), `now` the colours to wear instead (`skin`, `hair`, `coat`, `pants`, `boots`; missing ones stay). Call it again with the new look as `was` to change again.
 * Returns the vertices changed.
 */
export function dressPerson(root: Object3D, was: PersonOptions, now: Partial<Record<'skin' | 'hair' | 'coat' | 'pants' | 'boots', number>>): number {
  const a = personLook(was.seed ?? 1, was), swaps = new Map<number, number>();
  for (const k of ['skin', 'hair', 'coat', 'pants', 'boots'] as const) { const to = now[k]; if (to !== undefined && to !== a[k]) swaps.set(a[k], to); }
  return recolor(root, swaps);
}

/** Where things go on a person (joint, offset in the joint's frame, rotation), by name. Hand tools point along the hand's -y (down the forearm), like the weapon joints. */
export const PERSON_SOCKETS: Record<string, { joint: string; position: V3; quaternion?: Q4 }> = {
  handR: { joint: 'weapon', position: [0, 0, 0] },
  handL: { joint: 'offhand', position: [0, 0, 0] },
  back: { joint: 'spine', position: [0, 0.55, -0.32] },
  hipR: { joint: 'pelvis', position: [0.34, -0.1, 0] },
  hipL: { joint: 'pelvis', position: [-0.34, -0.1, 0] },
  head: { joint: 'head', position: [0, 0.55, 0] },
  chest: { joint: 'spine', position: [0, 0.5, 0.3] },
};

export type SocketTable = Record<string, { joint: string; position: V3; quaternion?: Q4 }>;
const rigSockets = new WeakMap<object, SocketTable>();

/**
 * Sockets for ANY model (a gun, a tool, a vehicle, an animal): one per joint (named like the joint), plus points on the model's bounding box, in the root joint's frame:
 * `top`, `bottom`, `front` (+z face), `back`, `left` (-x face), `right` (+x face), `centre`; a model with wheel joints (`wheelFR`...) also gets `driver` and `passenger` (seat height and
 * a little behind the middle, either side) and `roof` / `hood` / `trunk` (on the centre line). They are estimates from the shape: look once and nudge with `socket(..., at)`.
 */
export function modelSockets(def: ModelDef): SocketTable {
  const out: SocketTable = {}, rootJ = def.joints.find((j) => !j.parent) ?? def.joints[0];
  const abs = new Map<string, V3>();
  const place = (name: string): V3 => {
    if (abs.has(name)) return abs.get(name)!;
    const j = def.joints.find((x) => x.name === name)!, p = j.parent ? place(j.parent) : [0, 0, 0] as V3;
    const v: V3 = [p[0] + j.offset[0], p[1] + j.offset[1], p[2] + j.offset[2]]; abs.set(name, v); return v;
  };
  for (const j of def.joints) out[j.name] = { joint: j.name, position: [0, 0, 0] };
  const { min, max } = geometryFromModel(def).bounds(), r = place(rootJ.name);
  const at = (x: number, y: number, z: number): { joint: string; position: V3 } => ({ joint: rootJ.name, position: [x - r[0], y - r[1], z - r[2]] });
  const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2, cz = (min[2] + max[2]) / 2, w = max[0] - min[0], h = max[1] - min[1], l = max[2] - min[2];
  Object.assign(out, {
    top: at(cx, max[1], cz), bottom: at(cx, min[1], cz), front: at(cx, cy, max[2]), back: at(cx, cy, min[2]), left: at(min[0], cy, cz), right: at(max[0], cy, cz), centre: at(cx, cy, cz),
  });
  if (def.joints.some((j) => j.name.startsWith('wheel'))) {
    Object.assign(out, {
      driver: at(cx + w * 0.2, min[1] + h * 0.42, cz - l * 0.08), passenger: at(cx - w * 0.2, min[1] + h * 0.42, cz - l * 0.08),
      roof: at(cx, max[1], cz - l * 0.1), hood: at(cx, min[1] + h * 0.62, cz + l * 0.33), trunk: at(cx, min[1] + h * 0.62, cz - l * 0.38),
    });
  }
  return out;
}

/** Tell `socket` which names a rig has: `useSockets(rig.nodes, modelSockets(def))` (or your own table). Names in the table win over `PERSON_SOCKETS`. */
export function useSockets(nodes: Record<string, Object3D>, table: SocketTable | ModelDef): void {
  rigSockets.set(nodes, 'joints' in table && Array.isArray((table as ModelDef).joints) ? modelSockets(table as ModelDef) : table as SocketTable);
}

/**
 * A socket: an empty `Group` hung on a joint of a rig, that follows its animation. Put the thing you carry inside it (`socket(rig.nodes, 'handR').add(gunMesh)`), swap it by
 * removing and adding, hide it with `.visible = false`. `where` is a socket name (`PERSON_SOCKETS`, or those of `useSockets(nodes, def)`: guns, vehicles, any model) or a joint name of your own rig; `at` / `rotate` adjust it
 * (the held item's grip point goes at the socket origin). Calling it twice for the same socket and joint returns the same group.
 */
export function socket(nodes: Record<string, Object3D>, where: string, at: V3 = [0, 0, 0], rotate?: Q4): Group {
  const def = rigSockets.get(nodes)?.[where] ?? PERSON_SOCKETS[where], joint = def ? def.joint : where, node = nodes[joint];
  if (!node) throw new Error(`socket: no joint "${joint}" (joints: ${Object.keys(nodes).join(', ')})`);
  const key = 'socket:' + where;
  for (const c of node.children) if (c.name === key && c instanceof Group) return c;
  const g = new Group(); g.name = key;
  const p = def?.position ?? [0, 0, 0];
  g.position = [p[0] + at[0], p[1] + at[1], p[2] + at[2]];
  const q = rotate ?? def?.quaternion; if (q) g.quaternion = [...q];
  node.add(g);
  return g;
}
