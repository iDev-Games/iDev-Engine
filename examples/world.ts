import {
  loadStep, type ModelDef, Ambience, ViewmodelArms, type ArmHold, Gearbox, SpotLight, WorldQuery, Decals, Viewmodel, RigRagdoll, Inventory, Locks, torusGeometry,
  Building, buildBuilding, fenceModel, lakeGeometry, lampModel, signModel, wallModel, wellModel, boxGeometry, Animal, Npc, TOPICS, answer, compassWord, greeting, lowPolyBird, lowPolyDeer, lowPolyDuck, lowPolyRabbit, makePersona, poseBird, poseDeer, poseDuck, poseRabbit, poseVillager, villageName, type Pose, type PropModel, type PropSite, CarDamage, DayNight, Group, PointLight, Terrain, planBuilding, buildingMaterials, buildRuin, Ruin, type BuildingSite, WorldGen, cylinderGeometry, Engine, FoliageField, FpsController, Geometry, Material, Mesh, Texture, Vehicle,
  barkTextures, carveRiver, fallenLog, flowerPatch, generateBush, generateRock, lilyPad, mushroomCluster, reedClump, flowPath, fbm, generateTree, planRoute, grassTuft, leafTexture, fpsArm, lowPolyPerson, sculptPerson, PersonFace, PersonAnimator, meshesFromModel, proceduralMaterial, TREE_SPECIES,
  type BarkKind, type FoliageVariant, type River,
} from '../src/index';
import { loadLog, loadLongTasks, ImpostorAtlas, lowPolyMarksman, marksmanHigh, MARKSMAN_VIEW, MARKSMAN_MUZZLE, DEFENDER_VEHICLE, CAR_VEHICLE, lowPolyHatchback, lowPolyCarLab, lowPolyDefender } from '../src/advanced';

// ONE WORLD: rolling hills of grass and forest (every tree grown from a species and a seed, every tuft of grass a mesh of blades, all swaying), a terrain you reshape
// with tools (the foliage regrows on the new ground), roads you lay through the woods (they level and paint the ground and keep the trees off), trees you chop down
// (they fall as rigid bodies), and a car you can get into: walk, drive, dig, build, chop. Everything is generated in code.
//   F  walk in first person (mouse look, WASD, Shift run, Space jump)      E  get in / out of the car (walk up to it)      T  next tool      1-4  sun
//   tools: raise, dig, flatten, road (click waypoints, double-click or Enter builds it), route (click where to go: the road finds its own way), chop      WASD / arrows drive, Space brakes, R puts the car back on the road
const carDetailOf = (n: number) => n;
async function main() {
  // SLOW MODELS ARE BUILT ON WORKERS, first thing: a first-person arm meshes a distance field (about 5 s each) and the Defender bakes its ambient occlusion (about 3 s); on the main thread each freezes the tab
  // ("Page unresponsive"). By the time the load reaches them they are ready; with no worker support they are built in place as before.
  const inWorker = <T,>(kind: 'arm' | 'defender', opts: unknown, fallback: () => T): Promise<T> => new Promise((res) => {
    try {
      const w = new Worker(new URL('./modelWorker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e) => { w.terminate(); res(e.data.model as T); };
      w.onerror = () => { w.terminate(); res(fallback()); };
      w.postMessage({ kind, opts });
    } catch { res(fallback()); }
  });
  const armsMode = new URLSearchParams(location.search).get('arms'), carMode = new URLSearchParams(location.search).get('car');
  const armModels = armsMode === '0' ? Promise.resolve({} as { right?: ModelDef; left?: ModelDef })
    : Promise.all((['right', 'left'] as const).map((side) => inWorker('arm', { side, bare: armsMode === 'bare' }, () => fpsArm({ side, bare: armsMode === 'bare' })))).then(([right, left]) => ({ right, left }));
  const carCdetail = Number(new URLSearchParams(location.search).get('cardetail') ?? 1);
  const defenderModel = carMode === 'lab' || carMode === 'hatchback' ? null : inWorker('defender', { aoRays: 10, levels: carDetailOf(carCdetail) }, () => lowPolyDefender({ aoRays: 10, levels: carDetailOf(carCdetail) }));
  await loadStep('Starting WebGPU', 0);
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const engine = await Engine.create(canvas);
  await loadStep('Shaping the land', 0.02);
  const physics = engine.enablePhysics();
  const q = new URLSearchParams(location.search);
  const hills = q.get('hills') !== '0';
  const SIZE = 2048;
  const palette = { grass: 0x4a7a2e, grass2: 0x5d8a35, dirt: 0x66803a };
  // THE WORLD IS ENDLESS: WorldGen decides the land everywhere from the seed (hills, roads graded in, rivers cut) and the terrain is a window of it that scrolls with you
  const woods = (x: number, z: number) => 0.5 * Math.min(1, Math.max(0, (fbm(x * 0.011 + 3, z * 0.011, 3, 9) - 0.46) * 9));      // a road costs more through dense forest
  const gen = new WorldGen({ seed: Number(q.get('ts_seed') ?? 5), height: Number(q.get('th') ?? (hills ? 110 : 26)), scale: Number(q.get('ts') ?? (hills ? 5.5 : 1.6)), ridge: hills ? 0.05 : 0.12, start: [0, -30], routeCost: woods, riverChance: q.get('river') === '0' ? 0 : 0.85 });
  const terrain = Terrain.streaming(gen.height, { size: SIZE, resolution: 513, range: gen.range, seed: 5, palette, tint: gen.tint }, [0, -30]);
  engine.scene.add(terrain);
  await loadStep('Painting the ground', 0.025);
  if (new URLSearchParams(location.search).get('splat') === '0') terrain.addDetail(engine.device);   // ?splat=0: the old single detail map, to compare
  else terrain.addSplat(engine.device);                                                                  // grass, dirt, rock and sand layers blended per pixel
  engine.useTerrain(terrain);
  await loadStep('Reshaping the hills', 0.03);
  // THE HORIZON: a second, coarse terrain (16 km across, one sample per 64 cells, the hills only: no roads or rivers) lies 2.5 cells under the real one and follows you too, so the land runs on to the fog instead of ending at the window
  // Under the real terrain's window it dips 40 cells instead (a river's trench is deeper than 2.5, and the horizon would cover it): `carveHorizon` re-samples it when the window scrolls.
  const inNear = (x: number, z: number) => x > terrain.origin[0] + 96 && x < terrain.origin[0] + terrain.size - 96 && z > terrain.origin[1] + 96 && z < terrain.origin[1] + terrain.size - 96;
  const horizon = Terrain.streaming((x, z) => gen.base(x, z) - (inNear(x, z) ? 40 : 2.5), { size: 16384, resolution: 257, chunk: 32, range: gen.range, seed: 5, palette, lod: false, castShadow: false, persist: false }, [0, -30]);
  engine.scene.add(horizon);
  const carveHorizon = () => {
    const c = horizon.cell, r = horizon.resolution, x0 = terrain.origin[0] - 400, x1 = terrain.origin[0] + terrain.size + 400, z0 = terrain.origin[1] - 400, z1 = terrain.origin[1] + terrain.size + 400;
    for (let iz = Math.max(0, Math.floor((z0 - horizon.origin[1]) / c)); iz <= Math.min(r - 1, Math.ceil((z1 - horizon.origin[1]) / c)); iz++) for (let ix = Math.max(0, Math.floor((x0 - horizon.origin[0]) / c)); ix <= Math.min(r - 1, Math.ceil((x1 - horizon.origin[0]) / c)); ix++) {
      const x = horizon.origin[0] + ix * c, z = horizon.origin[1] + iz * c;
      horizon.setHeight(ix, iz, gen.base(x, z) - (inNear(x, z) ? 40 : 2.5));
    }
    horizon.refresh();
  };
  let carvePending = false;
  terrain.onScroll(() => { carvePending = true; });                // done a frame later (it is 7-45 ms: not on top of the scroll)
  const d = engine.device;
  const ui = engine.ui;

  await loadStep('Laying out the roads', 0.04);
  // ---------------------------------------------------------------------------------------------------------------- roads: a mask that keeps plants off them
  const MC = 4, TS = 1024, TN = TS / MC, stamps = new Map<number, Uint8Array>();          // 255 = on the road or in the water (nothing grows), 128 = the verge (no trees, grass ok)
  const tileKey = (i: number, j: number) => (i + 4096) * 8192 + (j + 4096);
  const stamp = (x: number, z: number, r: number, v: number) => {
    for (let tj = Math.floor((z - r) / TS); tj <= Math.floor((z + r) / TS); tj++) for (let ti = Math.floor((x - r) / TS); ti <= Math.floor((x + r) / TS); ti++) {
      let tile = stamps.get(tileKey(ti, tj));
      if (!tile) stamps.set(tileKey(ti, tj), tile = new Uint8Array(TN * TN));
      const i0 = Math.max(0, Math.floor((x - r - ti * TS) / MC)), i1 = Math.min(TN - 1, Math.floor((x + r - ti * TS) / MC)), j0 = Math.max(0, Math.floor((z - r - tj * TS) / MC)), j1 = Math.min(TN - 1, Math.floor((z + r - tj * TS) / MC));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (Math.hypot(ti * TS + i * MC + MC / 2 - x, tj * TS + j * MC + MC / 2 - z) <= r) tile[j * TN + i] = Math.max(tile[j * TN + i], v);
    }
  };
  const stampAt = (x: number, z: number) => { const ti = Math.floor(x / TS), tj = Math.floor(z / TS), tile = stamps.get(tileKey(ti, tj)); return tile ? tile[Math.floor((z - tj * TS) / MC) * TN + Math.floor((x - ti * TS) / MC)] : 0; };
  const maskAt = (x: number, z: number) => Math.max(gen.mask(x, z), stampAt(x, z));
  const noGrass = (x: number, z: number) => (maskAt(x, z) === 255 ? 0 : 1);
  // trees far away must not make the generator build regions (about 100 ms each, in one frame): where the regions do not exist yet there is no road or river to avoid
  const noTrees = (x: number, z: number) => ((gen.ready(x, z) ? maskAt(x, z) : stampAt(x, z)) >= 128 ? 0 : 1);
  /** Catmull-Rom through the waypoints, a sample every ~2.5 cells. */
  const spline = (pts: [number, number][]): [number, number][] => {
    const out: [number, number][] = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)], n = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 2.5));
      for (let k = 0; k < n; k++) {
        const t = k / n, t2 = t * t, t3 = t2 * t, f = (a: number, b: number, c: number, e: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - e) * t2 + (-a + 3 * b - 3 * c + e) * t3);
        out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
      }
    }
    out.push(pts[pts.length - 1]);
    return out;
  };
  const roads: [number, number][][] = [];
  /** Level the ground along the waypoints (a gentle grade: the height profile is the terrain's, smoothed), paint it, and keep the plants off it. */
  const buildRoad = (way: [number, number][]) => {
    const s = spline(way), raw = s.map(([x, z]) => terrain.heightAt(x, z)), W = 10;
    const prof = raw.map((_, i) => { let a = 0, n = 0; for (let k = Math.max(0, i - W); k <= Math.min(raw.length - 1, i + W); k++) { a += raw[k]; n++; } return a / n; });
    s.forEach(([x, z], i) => { terrain.flatten(x, z, 8, prof[i], 0.9); });
    terrain.paintPath(s, 7, 'road');
    for (const [x, z] of s) { stamp(x, z, 9, 128); stamp(x, z, 4.2, 255); }
    terrain.refresh();
    roads.push(s);
    return s;
  };
  // the start site, where you begin and the first road leaves from
  const cx = 0, cz = -30;
  const clear = (x: number, z: number) => { const t = Math.min(1, Math.max(0, (Math.hypot(x - cx, z - cz) - 70) / 210)); return t * t * (3 - 2 * t); };   // a soft-edged clearing, not a wall
  const forest = (x: number, z: number, shift = 0) => Math.min(1, Math.max(0, (fbm((x + shift) * 0.011 + 3, (z + shift) * 0.011, 3, 9) - 0.46) * 9)) * clear(x, z) * noTrees(x, z);
  const road0: [number, number][] = gen.startRoad ?? [[cx, cz], [cx + 20, cz], [cx + 40, cz], [cx + 60, cz]];
  /** The window of the terrain now (x0, z0, x1, z1), inset by `m`. */
  const win = (m = 30): [number, number, number, number] => [terrain.origin[0] + m, terrain.origin[1] + m, terrain.origin[0] + terrain.size - m, terrain.origin[1] + terrain.size - m];

  await loadStep('Planting grass', 0.1);
  // ---------------------------------------------------------------------------------------------------------------- grass
  const grassMat = new Material({ color: 0xb4c898, roughness: 0.8, keepNormals: true, wind: { strength: 0.55, scale: 0.16, speed: 1.7, height: 0.9 } });
  const tuftA = new Geometry(grassTuft({ seed: 1, blades: 11, height: 0.8, width: 0.085, spread: 0.32 }));
  const tuftB = new Geometry(grassTuft({ seed: 2, blades: 8, height: 1.1, width: 0.075, spread: 0.38, bend: 0.6, dry: 0.2 }));
  const farA = new Geometry(grassTuft({ seed: 1, blades: 5, height: 0.8, width: 0.14, spread: 0.34, segments: 2 }));
  const farB = new Geometry(grassTuft({ seed: 2, blades: 4, height: 1.1, width: 0.13, spread: 0.4, bend: 0.6, dry: 0.2, segments: 2 }));
  const grassVariants: FoliageVariant[] = [[tuftA, farA], [tuftB, farB]].map(([near, far]) => ({ lods: [[{ geometry: near, material: grassMat, castShadow: false }], [{ geometry: far, material: grassMat, castShadow: false }]] }));
  const meadowMask = (x: number, z: number) => 1 - Math.min(1, Math.max(0, (fbm(x * 0.011 + 3, z * 0.011, 3, 9) - 0.56) * 7));
  const grass = new FoliageField(engine.scene, grassVariants, {
    ground: terrain, cell: 3, radius: 170, perCell: 34, lodDistances: [36], gpu: q.get('gpu') !== '0' && q.get('gpugrass') !== '0' ? { device: d, renderer: engine.renderer } : undefined, minInterval: 75, buildMs: 4, plantHeight: 2, seed: 3, scale: [0.8, 1.35], tilt: 0.5, sink: 0.05, jitter: 0.3,
    density: (x, z) => (0.55 + 0.45 * meadowMask(x, z)) * noGrass(x, z),
  });

  await loadStep('Growing the forest', 0.18);
  // ---------------------------------------------------------------------------------------------------------------- trees
  const barkMat = (kind: BarkKind, seed: number) => { const b = barkTextures(kind, seed); return new Material({ color: 0xffffff, map: Texture.fromPixels(d, b.width, b.height, b.albedo), normalMap: Texture.fromPixels(d, b.width, b.height, b.normal, { srgb: false }), normalScale: 1.5, roughness: 0.95 }); };
  const barks: Record<string, Material> = { oak: barkMat('oak', 1), birch: barkMat('birch', 2), spruce: barkMat('conifer', 3), pine: barkMat('conifer', 4) };
  const sprig = (kind: 'leaf' | 'needle', seed: number) => { const t = leafTexture(kind, seed); return Texture.fromPixels(d, t.width, t.height, t.rgba); };
  const leafMat = (kind: 'leaf' | 'needle', seed: number) => new Material({ color: 0xffffff, map: sprig(kind, seed), alphaCutoff: 0.42, roughness: 1, keepNormals: true, wind: { strength: 0.7, scale: 0.1, speed: 1.4, height: 30 } });
  const mats = { leaf: leafMat('leaf', 1), needle: leafMat('needle', 2) };
  const variants = (species: string, seeds: number[]): FoliageVariant[] => seeds.map((seed) => ({
    lods: (impFrom > 0 ? [0] as const : [0, 1, 2] as const).map((lod) => {
      const t = generateTree(species, seed, { lod });
      return [
        { geometry: new Geometry(t.trunk), material: barks[species], castShadow: lod === 0 },
        { geometry: new Geometry(t.leaves), material: mats[TREE_SPECIES[species].leaf.kind], castShadow: lod === 0 },
      ];
    }),
  }));
  const low = q.get('view') === 'low';
  const impFrom = Number(q.get('imp') ?? 110);
  const imp2 = Number(q.get('imp2') ?? 260);                                     // the second, cheaper impostor tier starts here (0 = one tier)                                   // impostors (octahedral billboards baked from each tree, seen from every side and from above) take over from this distance; ?imp=0 turns them off
  const treeOpts = { impostor: impFrom > 0 ? { device: d, renderer: engine.renderer, from: impFrom, gpu: q.get('gpu') !== '0', frames: Number(q.get('impf') ?? 12), tile: Number(q.get('impt') ?? 160) } : undefined, ground: terrain, cell: 12, radius: Number(q.get('near') ?? 420), edgeFade: impFrom > 0 ? 0 : 0.2, perCell: 3, tilt: 0, sink: 0.3, lodDistances: impFrom > 0 ? [] : [64, 110], fadeWidth: 0.03, qualityRadius: false, minInterval: 70, cellBudget: 80, minNormalY: 0.8, jitter: 0.12, plantHeight: 60 };
  const stands = [
    { species: 'oak', seeds: [11, 23, 37, 41], seed: 21, scale: [0.85, 1.2] as [number, number], dens: (x: number, z: number) => forest(x, z) * 0.9 },
    { species: 'birch', seeds: [5, 9], seed: 22, scale: [0.85, 1.15] as [number, number], dens: (x: number, z: number) => forest(x, z) * 0.25 },
    { species: 'spruce', seeds: [3, 8], seed: 23, scale: [0.85, 1.2] as [number, number], dens: (x: number, z: number) => forest(x, z, 140) * 0.2 },
  ].map((s) => {
    const v = variants(s.species, s.seeds);
    // THE SECOND IMPOSTOR TIER: from ?imp2= m the near field reads small pictures (8 x 8 views of 64 px) - the same ones the far forest uses - because a tree seen small does not need big ones and the big atlases cost texture traffic
    const t2 = impFrom > 0 && imp2 > 0 ? v.map((vv) => ImpostorAtlas.bake(d, vv.lods[0].map((p) => ({ geometry: p.geometry, material: p.material })), { frames: 8, tile: 64 })) : undefined;
    const impostor = treeOpts.impostor && t2 ? { ...treeOpts.impostor, gpu: q.get('gpu') !== '0', tier2: { from: imp2, atlases: t2 } } : treeOpts.impostor;
    return { ...s, variants: v, tier2: t2, field: new FoliageField(engine.scene, v, { ...treeOpts, impostor, seed: s.seed, scale: s.scale, density: s.dens }) };
  });
  const [oaks, birches, spruces] = stands.map((s) => s.field);
  const blobMat = new Material({ color: 0xffffff, roughness: 1, keepNormals: true });
  const farVariants = (species: string, seeds: number[]): FoliageVariant[] => seeds.map((seed) => { const t = generateTree(species, seed, { lod: 3 }); return { lods: [[{ geometry: new Geometry(t.trunk), material: barks[species], castShadow: false }, { geometry: new Geometry(t.leaves), material: blobMat, castShadow: false }]] }; });
  const farOpts = { ground: terrain, cell: 36, radius: 900, perCell: 6, tilt: 0, sink: 0.5, minNormalY: 0.72, jitter: 0.1, plantHeight: 70, innerRadius: 590, minInterval: 140, cellBudget: 60, cellReady: (x: number, z: number) => gen.ready(x, z) };
  const farForest = (x: number, z: number) => (hills ? Math.min(1, Math.max(0, (fbm(x * 0.0035 + 11, z * 0.0035, 4, 17) - 0.42) * 8)) : forest(x, z)) * noTrees(x, z);
  // THE FAR FOREST: with impostors it is made of the SAME trees as the near forest (their baked pictures are shared), one quad each, out to farRadius cells (?far=); without them the old blob trees
  const farRadius = Number(q.get('far') ?? 2600);
  // SECOND IMPOSTOR TIER: the far forest is seen small, so its pictures are small (8 x 8 views of 64 px); the near field keeps the big ones (12 x 12 of 160 px)
  const farAtlasCache = new Map<object, ImpostorAtlas[]>();
  const farAtlases = (s: (typeof stands)[number]): ImpostorAtlas[] => { let a = farAtlasCache.get(s); if (!a) { a = s.tier2 ?? s.variants.map((v) => ImpostorAtlas.bake(d, v.lods[0].map((p) => ({ geometry: p.geometry, material: p.material })), { frames: 8, tile: 64 })); farAtlasCache.set(s, a); } return a; };
  const farImpOpts = (s: (typeof stands)[number]) => ({ impostor: { device: d, renderer: engine.renderer, from: 1, only: true, gpu: q.get('gpu') !== '0', atlases: farAtlases(s), capacityShare: 0.25 } });
  const farImp = (s: (typeof stands)[number], seed: number, dens: (x: number, z: number) => number) =>
    new FoliageField(engine.scene, s.variants.map((v) => ({ lods: [], bake: v.lods[0] })), { ...farOpts, ...farImpOpts(s), radius: farRadius, innerRadius: Number(q.get('near') ?? 420) - 4, innerFade: 0, cell: 96, perCell: 192, minInterval: 300, cellBudget: 6, buildMs: 1.5, seed, scale: s.scale, density: dens });
  const [oakS, birchS, spruceS] = stands;
  const farOaks = impFrom > 0 ? farImp(oakS, 31, oakS.dens) : new FoliageField(engine.scene, farVariants('oak', [3, 5, 7, 9]), { ...farOpts, seed: 31, scale: [0.9, 1.3], density: (x, z) => farForest(x, z) * 0.7 });
  const farBirches = impFrom > 0 ? farImp(birchS, 33, birchS.dens) : null;
  const farSpruces = impFrom > 0 ? farImp(spruceS, 32, spruceS.dens) : new FoliageField(engine.scene, farVariants('spruce', [2, 4]), { ...farOpts, seed: 32, scale: [0.9, 1.3], density: (x, z) => farForest(x + 500, z) * 0.25 });
  await loadStep('Scattering rocks, bushes and flowers', 0.4);
  // ---------------------------------------------------------------------------------------------------------------- SCENERY: rocks, boulders, bushes, wild flowers
  // all FoliageFields like the trees: cell-hashed, any ground, kept off roads, water and house pads by the same mask; boulders are solid.
  const rockMat = proceduralMaterial(d, 'stone', { color: 0xffffff });
  const rockVariants = (seeds: number[]): FoliageVariant[] => seeds.map((seed) => ({ lods: ([2, 1, 0] as const).map((det) => [{ geometry: new Geometry(generateRock(seed, { detail: det })), material: rockMat, castShadow: det === 2 }]) }));
  const clusterN = (x: number, z: number, s = 0) => fbm(x * 0.017 + 40 + s, z * 0.017, 3, 61);
  const scenery = { ground: terrain, tilt: 0, jitter: 0.25 };
  const rocks = new FoliageField(engine.scene, rockVariants([1, 2, 3, 4, 5, 6, 7]), { ...scenery, cell: 12, radius: 230, perCell: 3, sink: 0.2, minNormalY: 0.45, lodDistances: [70, 150], plantHeight: 4, seed: 51, scale: [0.5, 1.6], minInterval: 80, cellBudget: 60,
    density: (x, z, _h, ny) => noTrees(x, z) * Math.min(1, Math.max(0, (clusterN(x, z) - 0.5) * 5) + (1 - ny) * 1.5) * 0.9 });
  const BOULDER_R = 1.0;                                                      // the radius of a unit rock, in cells
  const boulders = new FoliageField(engine.scene, rockVariants([11, 12, 13, 14]), { ...scenery, cell: 40, radius: 520, perCell: 1, sink: 0.9, minNormalY: 0.4, lodDistances: [160, 320], plantHeight: 12, seed: 52, scale: [3, 6.5], minInterval: 120, cellBudget: 30,
    density: (x, z, _h, ny) => noTrees(x, z) * Math.min(1, Math.max(0, (clusterN(x + 500, z, 9) - 0.56) * 5) + (1 - ny) * 0.8) * 0.5 });
  // bushes sway in the wind like the trees: the same wind shader, scaled to a plant 3 cells high (a tree's height is 30)
  const bushLeaf = new Material({ color: 0xffffff, map: sprig('leaf', 1), alphaCutoff: 0.42, roughness: 1, keepNormals: true, wind: { strength: 0.75, scale: 0.28, speed: 1.9, height: 3.2 } });
  const bushStem = new Material({ color: 0xffffff, roughness: 0.9, wind: { strength: 0.5, scale: 0.28, speed: 1.9, height: 3.2 } });
  const bushVariants: FoliageVariant[] = [1, 2, 3, 4, 5, 6].map((seed) => { const a = generateBush(seed, { lod: 0 }), b = generateBush(seed, { lod: 1 }); return { lods: [[{ geometry: new Geometry(a.stems), material: bushStem, castShadow: false }, { geometry: new Geometry(a.leaves), material: bushLeaf, castShadow: false }], [{ geometry: new Geometry(b.stems), material: bushStem, castShadow: false }, { geometry: new Geometry(b.leaves), material: bushLeaf, castShadow: false }]] }; });
  const bushes = new FoliageField(engine.scene, bushVariants, { ...scenery, cell: 9, radius: 200, perCell: 3, sink: 0.1, minNormalY: 0.65, lodDistances: [80], plantHeight: 4, seed: 53, scale: [0.8, 1.6], minInterval: 80, cellBudget: 50,
    density: (x, z) => noTrees(x, z) * (0.1 + 0.55 * Math.max(0, fbm(x * 0.03 + 7, z * 0.03, 3, 71) - 0.4) * 3) });
  const flowerMat = new Material({ color: 0xffffff, roughness: 0.8, keepNormals: true, wind: { strength: 0.35, scale: 0.16, speed: 1.7, height: 1.2 } });
  const flowers = new FoliageField(engine.scene, [0xf4f2ea, 0xf2d640, 0xe05a98, 0x8c6ad8, 0xe86a3a].map((c, k): FoliageVariant => ({ lods: [[{ geometry: new Geometry(flowerPatch(k + 1, c)), material: flowerMat, castShadow: false }]] })), { ...scenery, cell: 6, radius: 85, perCell: 3, sink: 0.02, minNormalY: 0.8, plantHeight: 2, seed: 54, scale: [0.8, 1.3], minInterval: 60, cellBudget: 40,
    density: (x, z) => noGrass(x, z) * Math.min(1, Math.max(0, (fbm(x * 0.028 + 21, z * 0.028, 3, 81) - 0.6) * 6)) });
  // water plants, forest floor, dead trees, rock faces
  const reeds = new FoliageField(engine.scene, [1, 2, 3, 4].map((k): FoliageVariant => ({ lods: [[{ geometry: new Geometry(reedClump(k)), material: flowerMat, castShadow: false }]] })), { ...scenery, cell: 4, radius: 95, perCell: 3, sink: 0.05, minNormalY: 0.5, plantHeight: 4, seed: 55, scale: [0.8, 1.4], minInterval: 70, cellBudget: 60,
    density: (x, z) => gen.waterEdge(x, z) * 0.9 });
  const lilyGround = { heightAt: (x: number, z: number) => { const a = gen.lakeAt(x, z); return a ? a.lake.level + 0.05 : terrain.heightAt(x, z); } };
  const lilies = new FoliageField(engine.scene, [1, 2, 3, 4, 5].map((k): FoliageVariant => ({ lods: [[{ geometry: new Geometry(lilyPad(k)), material: new Material({ color: 0xffffff, roughness: 0.6, keepNormals: true }), castShadow: false }]] })), { ground: lilyGround, tilt: 0, jitter: 0.2, cell: 7, radius: 130, perCell: 3, sink: 0, minNormalY: 0, plantHeight: 1, seed: 56, scale: [0.8, 1.6], minInterval: 80, cellBudget: 40,
    density: (x, z) => { const a = gen.lakeAt(x, z); return a && a.u < 0.88 && a.u > 0.2 && a.lake.depth < 6 ? Math.max(0, fbm(x * 0.05, z * 0.05, 2, 91) - 0.42) * 2.2 : 0; } });
  const fallenLogs = new FoliageField(engine.scene, [1, 2, 3, 4].map((k): FoliageVariant => ({ lods: [[{ geometry: new Geometry(fallenLog(k)), material: barks.oak, castShadow: true }]] })), { ...scenery, cell: 22, radius: 230, perCell: 1, sink: 0.25, minNormalY: 0.75, plantHeight: 3, seed: 57, scale: [0.8, 1.5], minInterval: 100, cellBudget: 30,
    density: (x, z) => noTrees(x, z) * (0.05 + 0.5 * forest(x, z)) });
  const mushroomMat = new Material({ color: 0xffffff, roughness: 0.7, keepNormals: true });
  const mushrooms = new FoliageField(engine.scene, [1, 2, 3, 4, 5, 6].map((k): FoliageVariant => ({ lods: [[{ geometry: new Geometry(mushroomCluster(k)), material: mushroomMat, castShadow: false }]] })), { ...scenery, cell: 9, radius: 75, perCell: 2, sink: 0.02, minNormalY: 0.7, plantHeight: 1, seed: 58, scale: [0.8, 1.5], minInterval: 80, cellBudget: 30,
    density: (x, z) => noGrass(x, z) * forest(x + 33, z) * 0.35 });
  const outcropVariants = [21, 22, 23, 24, 25].map((seed): FoliageVariant => ({ lods: ([2, 1, 0] as const).map((det) => [{ geometry: new Geometry(generateRock(seed, { detail: det, stretch: [1, 2.3, 1] })), material: rockMat, castShadow: det === 2 }]) }));
  const outcrops = new FoliageField(engine.scene, outcropVariants, { ...scenery, cell: 36, radius: 480, perCell: 1, sink: 1.2, minNormalY: 0.25, lodDistances: [150, 300], plantHeight: 20, seed: 60, scale: [3.5, 8], minInterval: 120, cellBudget: 30,
    density: (x, z, _h, ny) => noTrees(x, z) * Math.min(1, Math.max(0, (0.95 - ny) * 12)) * 0.8 });
  const fields = [grass, oaks, birches, spruces, farOaks, ...(farBirches ? [farBirches] : []), farSpruces, rocks, boulders, bushes, flowers, reeds, lilies, fallenLogs, mushrooms, outcrops];

  // ?tree=oak|birch|spruce|pine: a single tree in front of the camera instead of the world (for looking at a species)
  const solo = q.get('tree');
  if (solo) {
    const t = generateTree(solo, Number(q.get('seed') ?? 11));
    const gyy = terrain.heightAt(0, 0), a = new Mesh(new Geometry(t.trunk), barks[solo]), b = new Mesh(new Geometry(t.leaves), mats[TREE_SPECIES[solo].leaf.kind]);
    a.position = b.position = [0, gyy, 0];
    engine.scene.add(a, b);
    engine.camera.target = [0, gyy + t.height * 0.5, 0]; engine.camera.distance = t.height * 2.2; engine.camera.pitch = 0.1; engine.camera.yaw = 0.6;
    engine.start();
    (window as unknown as { __started: boolean }).__started = true;
    (window as unknown as { __example: unknown }).__example = { engine, terrain, tree: t };
    return;
  }

  await loadStep('Building the 4x4', 0.5);
  // ---------------------------------------------------------------------------------------------------------------- the car
  const kinds: Record<string, Material> = {
    paint: proceduralMaterial(d, 'paint', { color: 0xffffff, roughness: 0.55, clearcoat: 1, bump: 0 }),
    glass: new Material({ color: 0xffffff, roughness: 0.04, metalness: 0.3, clearcoat: 1 }),
    tyre: proceduralMaterial(d, 'rubber', { color: 0xffffff }),
    rim: new Material({ color: 0xffffff, roughness: 0.3, metalness: 1 }),
    chrome: new Material({ color: 0xffffff, roughness: 0.18, metalness: 1 }),
    dark: new Material({ color: 0xffffff, roughness: 0.6 }),
    light: new Material({ color: 0xffffff, roughness: 0.1, metalness: 0.4 }),
    lamp: new Material({ color: 0xffffff, roughness: 0.08, metalness: 0.3 }),
    taillamp: new Material({ color: 0xffffff, roughness: 0.2, metalness: 0.1 }),
    plate: new Material({ color: 0xffffff, roughness: 0.5 }),
    decal: new Material({ color: 0xffffff, roughness: 0.45, metalness: 0.1 }),
  };
  // the car: the Defender (default), ?car=hatchback the Golf-style hatchback, ?car=lab the hatchback built with PolyMesh; ?cardetail=2 builds the Defender body with a second subdivision level (4x the body triangles)
  const lab = q.get('car') === 'lab', hatch = q.get('car') === 'hatchback' || lab, defender = !hatch;
  const model = defender ? await defenderModel! : lab ? lowPolyCarLab() : lowPolyHatchback(q.get('paint') ? { paint: parseInt(q.get('paint')!, 16) } : {});
  const { origin, ...rig } = defender ? DEFENDER_VEHICLE : CAR_VEHICLE;
  const dir0 = Math.atan2(road0[3][0] - road0[0][0], road0[3][1] - road0[0][1]);
  let visual = meshesFromModel(model, { materials: kinds, origin });
  const makeCar = (x: number, z: number, heading: number) => {
    visual = meshesFromModel(model, { materials: kinds, origin });
    const c = new Vehicle(physics, engine.scene, { position: [x, terrain.heightAt(x, z) + 2.4, z], heading, ...rig, engineTorque: 1200, grip: 1.8, suspension: { stiffness: 3000, damping: 380, travel: 0.45 }, visual: { chassis: visual.body, wheels: visual.wheels } });
    if (lamps) lamps = makeLamps(visual.body);
    return c;
  };
  // THE CAR'S LAMPS: two headlight cones and two tail lights that ride on the body (at most 8 lights are drawn and these are added first, so they always make it); the lenses glow with them
  const lampMat = kinds.lamp, tailMat = kinds.taillamp;
  // where the lamps are on THIS car, relative to the body's origin (the chassis centre): the Defender's headlamps are at x 1.26, y 1.15, z 4.57 and its tail lamps at x 1.64, y 1.72, z -4.88
  const LAMPS = defender ? { head: [1.26, 1.15, 4.57], tail: [1.64, 1.72, -4.88] } : { head: [1.12, 1.05, 4.8], tail: [1.0, 1.0, -4.9] };
  const makeLamps = (body: Mesh) => {
    const spots = [1, -1].map((s) => { const l = new SpotLight([s * LAMPS.head[0], LAMPS.head[1], LAMPS.head[2]], [s * -0.03, -0.1, 1], 0.5, 0.55, 0xfff1d6, 260, 90); body.add(l); return l; });
    const tails = [1, -1].map((s) => { const l = new PointLight([s * LAMPS.tail[0], LAMPS.tail[1], LAMPS.tail[2]], 0xff2a1a, 6, 14); body.add(l); return l; });
    return { spots, tails };
  };
  let lamps: ReturnType<typeof makeLamps> | null = null;
  let car = makeCar(road0[2][0] + 3, road0[2][1], dir0);
  lamps = makeLamps(visual.body);
  // CRASHES LEAVE MARKS: dents, scuffed paint, doors and the bonnet that hang open and come off (CarDamage listens to the physics contacts)
  let damage = new CarDamage(physics, engine.scene, car, visual);

  await loadStep('Setting up the controls', 0.58);
  // ---------------------------------------------------------------------------------------------------------------- modes, tools, controls
  // DAY AND NIGHT: the sun crosses the sky, the light and sky change colour, the moon and stars come out; weather brings cloud, fog and rain (?time=18.5 ?weather=0.8 ?day=120 seconds per day, 0 = stopped)
  if (q.get('fog') !== '0') engine.renderer.volumetricFog = { density: Number(q.get('fogd') ?? 0.0018), falloff: 0.02, shafts: 1.2, range: 200 };   // volumetric fog and sun shafts (?fog=0 turns them off, ?fogd= the density)
  engine.renderer.taa = q.get('taa') !== '0';                                   // temporal anti-aliasing on (?taa=0 turns it off): it also calms the specular sparkle of fine bumps
  const clock = new DayNight(engine.renderer, { time: Number(q.get('time') ?? [9, 12, 17.7, 23][Number(q.get('sun') ?? 0)] ?? 9), weather: Number(q.get('weather') ?? 0), dayLength: Number(q.get('day') ?? 480) });
  engine.onFrame((dt) => clock.update(dt));

  type Mode = 'orbit' | 'walk' | 'drive' | 'drone';
  // FIRST PERSON ONLY: you walk, drive the car and fly the drone. The free camera (orbit) is a tool for the AI loop and the tests: ?cam=free, or any automated browser (navigator.webdriver)
  const toolCam = q.get('cam') === 'free' || (navigator.webdriver === true && q.get('cam') !== 'player');       // ?cam=player forces the player view in an automated browser
  let mode: Mode = toolCam ? 'orbit' : 'walk';
  // RIVERS: water finds its way downhill (flowPath), carveRiver cuts the channel (the level only ever falls downstream) and returns a ribbon with flowing ripples.
  // Plants stay out of the water, roads that cross it become fords, and the car drags through it.
  const waterMat = new Material({ color: 0x1c4a52, roughness: 0.04, metalness: 0, opacity: 0.8, transparent: true, water: { speed: 0.7, ripple: 1 } });
  const lakeMat = new Material({ color: 0x17414a, roughness: 0.04, metalness: 0, opacity: 0.86, transparent: true, water: { speed: 0.35, ripple: -0.8 } });
  const playerRivers: River[] = [];
  const waterMeshes = new Map<string, Mesh>();
  const addWater = (key: string, river: River) => { const m = new Mesh(new Geometry(river.geometry), waterMat); m.castShadow = false; m.frustumCulled = false; engine.scene.add(m); waterMeshes.set(key, m); };
  /** Water meshes follow the rivers of the regions that exist (made as you travel, dropped when far behind). */
  const syncWater = () => {
    const live = new Map(gen.rivers().map((r) => [r.key, r.river] as const));
    for (const [k, r] of live) if (!waterMeshes.has(k)) addWater(k, r);
    for (const [k, m] of waterMeshes) if (!k.startsWith('p') && !k.startsWith('L:') && !live.has(k)) { engine.scene.remove(m); m.geometry.dispose(); waterMeshes.delete(k); }
    const lakes = new Map(gen.lakes().map((l) => ['L:' + l.key, l] as const));
    for (const [k, l] of lakes) if (!waterMeshes.has(k)) { const m = new Mesh(new Geometry(lakeGeometry(l)), lakeMat); m.castShadow = false; m.frustumCulled = false; engine.scene.add(m); waterMeshes.set(k, m); }
    for (const [k, m] of waterMeshes) if (k.startsWith('L:') && !lakes.has(k)) { engine.scene.remove(m); m.geometry.dispose(); waterMeshes.delete(k); }
  };
  const addRiver = (x: number, z: number, seed = playerRivers.length + 1): River | null => {
    const way = flowPath(terrain, [x, z], { step: 6, seed, bounds: win(60), maxLength: 1400 });
    if (way.length < 14) return null;
    const river = carveRiver(terrain, way, { halfWidth: 7, depth: 3.5 });
    for (const [px, pz] of river.path) { stamp(px, pz, river.halfWidth + 3, 255); stamp(px, pz, river.halfWidth + 9, 128); }
    addWater('p' + playerRivers.length, river);
    playerRivers.push(river);
    return river;
  };
  /** Water depth under the point (cells), 0 on dry land. */
  const waterDepth = (x: number, z: number) => { let dd = gen.waterDepth(terrain, x, z); for (const r of playerRivers) dd = Math.max(dd, r.depthAt(terrain, x, z)); return dd; };
    const TOOLS = ['raise', 'dig', 'flatten', 'road', 'route', 'river', 'chop'] as const;
  let routeFrom: [number, number] | null = null;
  let tool = 0;
  const waypoints: [number, number][] = [];
  const hud = ui.text('', { anchor: 'top-left', x: 18, y: 16, size: 15, bold: true });
  const hint = ui.text('', { anchor: 'top-left', x: 18, y: 38, size: 13 });
  const marks: Mesh[] = [];
  const isTouch = !toolCam && (q.get('touch') === '1' || (matchMedia('(pointer: coarse)').matches && (navigator.maxTouchPoints ?? 0) > 0));
  if (isTouch) engine.input.touch = true;
  const playHint = document.createElement('div');                                       // shown while the mouse is not captured: click to play
  playHint.textContent = 'Click to play';
  playHint.style.cssText = 'position:fixed;left:50%;top:58%;transform:translateX(-50%);padding:14px 30px;background:rgba(14,18,22,0.78);color:#e8eef2;font:600 20px system-ui,sans-serif;border:1px solid rgba(255,255,255,0.25);border-radius:8px;pointer-events:none;z-index:5;display:none';
  document.body.appendChild(playHint);
  // TOUCH ACTIONS: the engine's touch controls give a stick (walk, drive, fly), a look pad and A / B / FIRE; the rest of the demo is keys, so on a touch screen they become buttons
  const touchBar = document.createElement('div');
  touchBar.style.cssText = 'position:fixed;right:10px;top:64px;display:none;flex-direction:column;gap:8px;z-index:7;touch-action:none;user-select:none;-webkit-user-select:none';
  const touchBtns: { el: HTMLElement; modes: Mode[] }[] = [];
  const tbtn = (label: string, modes: Mode[], down: () => void, up?: () => void) => {
    const el = document.createElement('div'); el.textContent = label;
    el.style.cssText = 'min-width:62px;padding:11px 8px;text-align:center;background:rgba(14,18,22,0.62);color:#fff;font:700 13px system-ui,sans-serif;border:1px solid rgba(255,255,255,0.34);border-radius:10px;touch-action:none';
    el.addEventListener('pointerdown', (e) => { e.preventDefault(); el.style.background = 'rgba(80,110,140,0.8)'; down(); });
    const end = () => { el.style.background = 'rgba(14,18,22,0.62)'; up?.(); };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end); el.addEventListener('pointerleave', end);
    touchBar.appendChild(el); touchBtns.push({ el, modes });
  };
  const tap = (key: string) => () => { window.dispatchEvent(new KeyboardEvent('keydown', { key })); window.dispatchEvent(new KeyboardEvent('keyup', { key })); };
  const updateTouchBar = () => { if (!isTouch) return; touchBar.style.display = 'flex'; for (const b of touchBtns) b.el.style.display = b.modes.includes(mode) ? 'block' : 'none'; };
  if (isTouch) {
    tbtn('USE', ['walk', 'drive'], tap('e'));                    // doors, keys, talk, get in and out of the car
    tbtn('RIFLE', ['walk'], tap('g'));
    tbtn('DRONE', ['walk'], tap('f'));
    tbtn('LIGHTS', ['walk', 'drive'], tap('l'));
    tbtn('LAND', ['drone'], tap('f'));
    tbtn('UP', ['drone'], () => { droneUp = true; }, () => { droneUp = false; });
    tbtn('DOWN', ['drone'], () => { droneDown = true; }, () => { droneDown = false; });
    tbtn('GEAR +', ['drone'], tap('e'));
    tbtn('GEAR -', ['drone'], tap('q'));
    tbtn('BOOST', ['drone'], () => { droneBoost = true; }, () => { droneBoost = false; });
    document.body.appendChild(touchBar);
  }
  const refreshHud = () => {
    const t = TOOLS[tool];
    void t;
    hud.set((mode === 'drive' ? 'Driving' : mode === 'walk' ? 'Walking' : mode === 'drone' ? 'Drone' : 'Free camera') + '  |  ' + clock.clock + ' ' + clock.weatherName);
    hint.set(mode === 'drive' ? 'WASD drive, Space brake, C camera, L lights, E get out, R put the car back' : mode === 'drone' ? 'WASD fly, Q / E gear down / up, Shift boost, mouse pitches and rolls (loops, flips, barrel rolls: a banked drone turns), left click up, right click down, F land' : toolCam ? 'F walk, E car (walk up to it), L lights, 1-4 time of day, [ ] weather' : 'WASD walk, mouse look, G rifle, F drone, E car and doors, L lights, 1-4 time of day, [ ] weather');
    playHint.style.display = !toolCam && !isTouch && mode !== 'drive' && !document.pointerLockElement ? 'block' : 'none';
    updateTouchBar();
  };
  refreshHud();

  await loadStep('Raising the houses', 0.64);
  // ---------------------------------------------------------------------------------------------------------------- BUILDINGS you can walk into
  // gen.buildings() are sites (a village round each town); the ones within 520 cells get meshes, the ones within 130 get static boxes for the car, E opens the door
  // nearest to you, at night the lit ones glow and get a light per room (at most 6).
  // WEATHERING for the houses: tones of their own, stains, rain streaks, a dirty foot, moss on the roofs (`?wear=0` turns it off to compare)
  const weatherOn = new URLSearchParams(location.search).get('wear') !== '0';
  const bm = buildingMaterials(d, { weather: weatherOn });
  // LOCKS AND KEYS (game/locks.ts): the sheds are locked (nobody lives in them); a key lies on the ground a few cells away. E picks it up, E at the door unlocks it with the key.
  const inv = new Inventory(), locks = new Locks();
  interface KeyPickup { lockId: string; key: string; mesh: Group; x: number; z: number }
  const keyPickups: KeyPickup[] = [];
  const keyMat = new Material({ color: 0xe0b84a, roughness: 0.28, metalness: 0.9 });
  const makeKey = (lockId: string, key: string, x: number, z: number) => {
    const g = new Group(), ring = new Mesh(torusGeometry(0.22, 0.07, 8, 14), keyMat), shaft = new Mesh(boxGeometry(0.1, 0.1, 0.62), keyMat), t1 = new Mesh(boxGeometry(0.1, 0.2, 0.1), keyMat), t2 = new Mesh(boxGeometry(0.1, 0.14, 0.1), keyMat);
    ring.position = [0, 0, -0.5]; shaft.position = [0, 0, 0]; t1.position = [0, -0.1, 0.2]; t2.position = [0, -0.07, 0.04];
    ring.setEuler(Math.PI / 2, 0, 0); g.add(ring, shaft, t1, t2); g.scale = [1.4, 1.4, 1.4];
    for (const m of g.children) (m as Mesh).castShadow = true;
    g.position = [x, terrain.heightAt(x, z) + 0.9, z]; engine.scene.add(g);
    keyPickups.push({ lockId, key, mesh: g, x, z });
  };
  let dropNpcsHook: (l: LiveB) => void = () => {};
  interface LiveB { site: BuildingSite; b: Building; group: Group; doors: Mesh[]; items: { mesh: Mesh; body: ReturnType<typeof physics.addBody> }[]; bodies: ReturnType<typeof physics.addBody>[]; lights: PointLight[]; lightMode?: string }
  const liveB = new Map<string, LiveB>();
  const yawQ = (a: number): [number, number, number, number] => [0, Math.sin(a / 2), 0, Math.cos(a / 2)];
  const makeBuilding = (site: BuildingSite): LiveB => {
    // the floor stands 0.35 above the levelled ground (terrain triangles never lie exactly flat), the foundation reaches 3 cells down, and the yard's fence follows the land
    const by = site.y + 0.35, plan = planBuilding(site.seed, site.kind), cs = Math.cos(site.yaw), sn = Math.sin(site.yaw);
    const ground = (lx: number, lz: number) => terrain.heightAt(site.x + lx * cs + lz * sn, site.z - lx * sn + lz * cs) - by;
    const b = new Building(plan, site.x, by, site.z, site.yaw, buildBuilding(plan, ground)), group = new Group();
    group.position = [site.x, by, site.z]; group.quaternion = yawQ(site.yaw);
    const add = (name: keyof typeof bm, g: { positions: number[] | Float32Array }, castShadow = true) => { if (!g.positions.length) return; const m = new Mesh(new Geometry(g as never), bm[name]); m.castShadow = castShadow; group.add(m); return m; };
    const B = b.model.batches;
    for (const k of ['wall', 'boards', 'inner', 'floor', 'roof', 'trim', 'furniture', 'cloth', 'metal', 'books'] as const) add(k, B[k]);
    add(b.plan.lit ? 'glassLit' : 'glassDark', B.glass, false);
    const doors = b.model.doors.map((dm) => { const m = new Mesh(new Geometry(dm.geometry as never), bm.door); m.position = [...dm.pivot] as [number, number, number]; group.add(m); return m; });
    engine.scene.add(group);
    if (site.kind === 'shed' && !locks.get(site.key)) {                       // a locked shed and its key on the ground, 8-11 cells from the door
      const key = 'key:' + site.key;
      locks.add(site.key, { key, difficulty: 2, strength: 3, name: 'the shed' });
      if (!inv.has(key)) { const a = Math.sin(site.seed * 12.9898) * 43758.5453 % (Math.PI * 2), r = 8 + (Math.abs(Math.sin(site.seed * 78.233)) * 3); makeKey(site.key, key, site.x + Math.cos(a) * r, site.z + Math.sin(a) * r); }
    }
    return { site, b, group, doors, items: [], bodies: [], lights: [] };
  };
  const dropBodies = (l: LiveB) => { for (const bd of l.bodies) physics.removeBody(bd); l.bodies.length = 0; };
  /** Loose items (chairs, crates, barrels) are rigid bodies while you are near; they go back to where they stood when you leave. */
  const spawnItems = (l: LiveB) => {
    for (const it of l.b.model.items) {
      const [wx, wz] = l.b.toWorld(it.at[0], it.at[2]), mesh = new Mesh(new Geometry(it.geometry as never), bm.furniture);
      mesh.castShadow = true; engine.scene.add(mesh);
      if (it.cloth) { const cm = new Mesh(new Geometry(it.cloth as never), bm.cloth); cm.castShadow = true; mesh.add(cm); }
      const body = physics.addBody({ shape: { type: 'box', half: it.half }, mass: it.mass, position: [wx, l.b.y + it.at[1], wz], quaternion: yawQ(l.site.yaw + it.rot), friction: 0.7, restitution: 0.15, mesh });
      l.items.push({ mesh, body });
    }
  };
  const dropItems = (l: LiveB) => { for (const i of l.items) { physics.removeBody(i.body); engine.scene.remove(i.mesh); i.mesh.geometry.dispose(); for (const c of i.mesh.children) (c as Mesh).geometry?.dispose(); } l.items.length = 0; };
  const collectKey = (): boolean => {
    for (let i = 0; i < keyPickups.length; i++) {
      const k = keyPickups[i];
      if (Math.hypot(k.x - fps.x, k.z - fps.z) < 3.6) { inv.add(k.key); engine.scene.remove(k.mesh); keyPickups.splice(i, 1); engine.ui.toast?.('Picked up a shed key'); engine.audio.click(); return true; }
    }
    return false;
  };
  // ABANDONED BUILDINGS (gen.ruins(), world/ruins.ts): concrete frames to fly the drone through. Built when within 700 cells (one per call), solid for the walker, the drone and (near) the car.
  interface LiveR { key: string; r: Ruin; group: Group; bodies: ReturnType<typeof physics.addBody>[] }
  const liveR = new Map<string, LiveR>();
  const ruinMat = { concrete: proceduralMaterial(d, 'concrete', { color: 0xffffff }), metal: proceduralMaterial(d, 'rust', { color: 0xffffff, tile: 2 }), brick: proceduralMaterial(d, 'brick', { color: 0xffffff, tile: 4 }), tags: new Material({ color: 0xffffff, roughness: 0.7 }) };
  const syncRuins = (fx: number, fz: number) => {
    const keys = new Set<string>(); let built = 0;
    for (const s of gen.ruins()) {
      keys.add(s.key);
      const dist = Math.hypot(s.x - fx, s.z - fz);
      let l = liveR.get(s.key);
      if (!l && dist < 700 && built < 1) {
        built++;
        const model = buildRuin(s.seed), r = new Ruin(s.x, s.y, s.z, s.yaw, model), group = new Group();
        group.position = [s.x, s.y, s.z]; group.quaternion = yawQ(s.yaw);
        for (const [k, geo] of Object.entries(model.batches)) { const m = new Mesh(new Geometry(geo as never), ruinMat[k as keyof typeof ruinMat]); m.castShadow = k !== 'tags'; group.add(m); }
        engine.scene.add(group); l = { key: s.key, r, group, bodies: [] }; liveR.set(s.key, l);
      }
      if (!l) continue;
      if (dist < 150 && !l.bodies.length) for (const bx of l.r.model.solids) {                 // static boxes for the car: the ones it can reach
        if (bx.y0 > 5) continue;
        const [cx, cz] = l.r.toWorld((bx.x0 + bx.x1) / 2, (bx.z0 + bx.z1) / 2);
        l.bodies.push(physics.addBody({ shape: { type: 'box', half: [(bx.x1 - bx.x0) / 2, (bx.y1 - bx.y0) / 2, (bx.z1 - bx.z0) / 2] }, mass: 0, position: [cx, l.r.y + (bx.y0 + bx.y1) / 2, cz], quaternion: yawQ(s.yaw), friction: 0.8 }));
      } else if (dist > 200 && l.bodies.length) { for (const b of l.bodies) physics.removeBody(b); l.bodies.length = 0; }
    }
    for (const [k, l] of liveR) if (!keys.has(k) || Math.hypot(l.r.x - fx, l.r.z - fz) > 900) { for (const b of l.bodies) physics.removeBody(b); engine.scene.remove(l.group); for (const c of l.group.children) (c as Mesh).geometry?.dispose(); liveR.delete(k); }
  };
  const destroyBuilding = (l: LiveB) => { for (let i = keyPickups.length - 1; i >= 0; i--) if (keyPickups[i].lockId === l.site.key) { engine.scene.remove(keyPickups[i].mesh); keyPickups.splice(i, 1); } dropNpcsHook(l); dropBodies(l); dropItems(l); for (const li of l.lights) engine.scene.remove(li); engine.scene.remove(l.group); for (const c of l.group.children) (c as Mesh).geometry?.dispose(); };
  let nightNow = 0;
  const syncBuildings = (fx: number, fz: number) => {
    const sites = gen.buildings(), keys = new Set<string>();
    let built = 0;                                                         // one new building per call (every 16 frames): a house takes tens of milliseconds to make
    for (const s of sites) {
      keys.add(s.key);
      const dist = Math.hypot(s.x - fx, s.z - fz);
      let l = liveB.get(s.key);
      if (!l && dist < 520 && built < 1) { built++; l = makeBuilding(s); liveB.set(s.key, l); }
      if (!l) continue;
      // solid boxes for the car, only while it is near
      if (dist < 130 && !l.bodies.length) for (const bx of l.b.model.shell) {
        const [cx, cz] = l.b.toWorld((bx.x0 + bx.x1) / 2, (bx.z0 + bx.z1) / 2);
        l.bodies.push(physics.addBody({ shape: { type: 'box', half: [(bx.x1 - bx.x0) / 2, (bx.y1 - bx.y0) / 2, (bx.z1 - bx.z0) / 2] }, mass: 0, position: [cx, l.b.y + (bx.y0 + bx.y1) / 2, cz], quaternion: yawQ(s.yaw), friction: 0.8 }));
      } else if (dist > 170 && l.bodies.length) dropBodies(l);
      if (dist < 90 && !l.items.length && l.b.model.items.length) spawnItems(l); else if (dist > 130 && l.items.length) dropItems(l);
      // lamps: one per room, only on lit buildings near the player at night
      // by day a weak warm FILL per room while you are near it: the renderer's ambient is a sky/ground hemisphere, so an interior would otherwise be cold with a brown ceiling
      const mode = nightNow > 0.5 && l.b.plan.lit && dist < 110 ? 'night' : nightNow <= 0.5 && dist < 36 ? 'fill' : '';
      if (mode !== l.lightMode) { for (const li of l.lights) engine.scene.remove(li); l.lights.length = 0; l.lightMode = ''; }
      if (mode && !l.lights.length && [...liveB.values()].reduce((n, o) => n + o.lights.length, 0) < 3) {
        l.lightMode = mode;
        for (const lp of l.b.model.lights) { const [wx, wz] = l.b.toWorld(lp[0], lp[2]), li = new PointLight([wx, l.b.y + lp[1], wz], mode === 'night' ? 0xffd49a : 0xffe2b8, mode === 'night' ? 26 : 9, mode === 'night' ? 26 : 30); engine.scene.add(li); l.lights.push(li); }
      }
    }
    for (const [k, l] of liveB) if (!keys.has(k) || Math.hypot(l.site.x - fx, l.site.z - fz) > 700) { destroyBuilding(l); liveB.delete(k); }
  };
  const animateBuildings = (dt: number, fx: number, fz: number) => {
    for (const l of liveB.values()) {
      if (Math.hypot(l.site.x - fx, l.site.z - fz) > 160) continue;
      l.b.update(dt);
      l.doors.forEach((m, i) => { m.quaternion = yawQ(l.b.doorAngle(i)); });
    }
  };
  /** Open or close the door nearest to (x, z) if one is within reach; returns true if it did. */
  const useDoor = (x: number, z: number): boolean => {
    let best: { l: LiveB; index: number; distance: number } | null = null;
    for (const l of liveB.values()) { if (!l.b.near(x, z, 10)) continue; const n = l.b.nearestDoor(x, z, 8); if (n && (!best || n.distance < best.distance)) best = { l, ...n }; }
    if (!best) return false;
    const r = locks.use(best.l.site.key, inv);                                // a locked door stays shut unless the player has its key
    if (!r.opened) { engine.ui.toast?.(r.need ? `Locked: ${r.name} needs its key` : `Locked: ${r.name}`); engine.audio.click(); return true; }
    if (r.reason === 'unlocked') engine.ui.toast?.(`Unlocked ${r.name} with the key`);
    best.l.b.toggleDoor(best.index);
    return true;
  };
  const collideBuildings = (x: number, z: number): [number, number] => {
    for (const l of liveR.values()) if (l.r.near(x, z, 3)) [x, z] = l.r.collide(x, z, 0.9, fps.feetY);
    for (const l of liveB.values()) if (l.b.near(x, z, 3)) {
      [x, z] = l.b.collide(x, z, 0.9, fps.feetY);
      for (const it of l.items) {                                                            // a walker pushes loose things: they slide away, the walker is held back a little
        const p = it.body.position, dx = p[0] - x, dz = p[2] - z, d = Math.hypot(dx, dz), reach = Math.max(it.body.invMass ? 0 : 0, 1.0) + 0.9;
        if (d < reach && d > 1e-6 && Math.abs(p[1] - fps.feetY) < 4) {
          it.body.velocity = [it.body.velocity[0] * 0.5 + (dx / d) * 6, it.body.velocity[1], it.body.velocity[2] * 0.5 + (dz / d) * 6]; it.body.wake();
          x -= (dx / d) * (reach - d) * 0.5; z -= (dz / d) * (reach - d) * 0.5;
        }
      }
    }
    return [x, z];
  };
  /** The floor under the walker: the terrain, or the floor / stair of the building they are in (chosen by where their feet are). */
  const groundHere = (x: number, z: number): number => { let h = terrain.heightAt(x, z); const wd = waterDepth(x, z); if (wd > 2.4) h += wd - 2.4;           // deep water: you float, head above it
     for (const l of liveB.values()) if (l.b.near(x, z, 2)) { const f = l.b.floorAt(x, z, fps.feetY); if (f !== null) h = f; } return h; };

  await loadStep('Building fences, lamps and wells', 0.74);
  // ---------------------------------------------------------------------------------------------------------------- ROADSIDE and VILLAGE PROPS
  // fences and dry-stone walls along the road, lamp posts and signposts, wells (gen.props()). Meshes within 420 cells, static boxes for the car within 140, line and box
  // collision for the walker, the three nearest lamps light up at night. A fence or wall is built in SECTIONS of three segments; a car (anything of mass 10 or more) that hits a
  // fence, wall, lamp post or sign faster than 6 cells/s breaks it: a section turns into loose planks or stones, a post or sign falls over as a rigid body.
  const propMat: Record<string, Material> = {
    wood: proceduralMaterial(d, 'wood', { color: 0xffffff, tile: 3, bump: 0.8, roughness: 0.8 }), stone: rockMat, metal: proceduralMaterial(d, 'steel', { color: 0xffffff, tile: 2, roughness: 0.55 }),
    glass: new Material({ color: 0x3a3022, roughness: 0.3, emissive: 0xffc77a, emissiveIntensity: 0 }), paint: proceduralMaterial(d, 'limewash', { color: 0xffffff, tile: 3 }),
  };
  type PBody = ReturnType<typeof physics.addBody>;
  interface Section { group: Group; model: PropModel; bodies: PBody[]; broken: boolean }
  interface LiveP { site: PropSite; sections: Section[] }
  const liveP = new Map<string, LiveP>();
  const bodyOwner = new Map<PBody, { l: LiveP; s: Section }>();
  const debris: { body: PBody; node: Group | Mesh }[] = [];
  const lampLights: PointLight[] = [];
  const plankMat = new Material({ color: 0x8a6a48, roughness: 0.85 });
  if (weatherOn) { propMat.wood.weather = { strength: 0.8, scale: 3 }; propMat.paint.weather = { strength: 0.9, scale: 3 }; plankMat.weather = { strength: 0.8, scale: 3 }; }   // fences and walls: stains and streaks (their origin is not on the ground, so no dirty foot)
  const gnd = (x: number, z: number) => terrain.heightAt(x, z);
  const sectionModels = (s: PropSite): PropModel[] => {
    if (s.kind === 'fence' || s.kind === 'wall') {
      const out: PropModel[] = [];
      for (let i = 0; i + 1 < s.pts.length; i += 3) { const pts = s.pts.slice(i, i + 4); if (pts.length >= 2) out.push(s.kind === 'fence' ? fenceModel(pts, gnd) : wallModel(pts, gnd, s.seed + i)); }
      return out;
    }
    return [s.kind === 'lamp' ? lampModel() : s.kind === 'sign' ? signModel(s.seed) : wellModel(s.seed)];
  };
  const makeProp = (s: PropSite): LiveP => {
    const line = s.kind === 'fence' || s.kind === 'wall';
    const sections = sectionModels(s).map((model): Section => {
      const group = new Group();
      if (!line) { group.position = [s.x, terrain.heightAt(s.x, s.z), s.z]; group.quaternion = yawQ(s.yaw); }
      for (const [k, g] of Object.entries(model.batches)) { if (!g) continue; const m = new Mesh(new Geometry(g as never), propMat[k]); m.castShadow = k !== 'glass'; group.add(m); }
      engine.scene.add(group);
      return { group, model, bodies: [], broken: false };
    });
    return { site: s, sections };
  };
  const breakable = (k: string) => k !== 'well';
  const dropSection = (sec: Section) => { for (const b of sec.bodies) { physics.removeBody(b); bodyOwner.delete(b); } sec.bodies.length = 0; };
  const propBodies = (l: LiveP) => {
    const s = l.site;
    for (const sec of l.sections) {
      if (sec.broken || sec.bodies.length) continue;
      const m = sec.model, add = (body: PBody) => { sec.bodies.push(body); if (breakable(s.kind)) bodyOwner.set(body, { l, s: sec }); };
      if (m.segs.length) for (const [x0, z0, x1, z1] of m.segs) {
        const len = Math.hypot(x1 - x0, z1 - z0), mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
        add(physics.addBody({ shape: { type: 'box', half: [len / 2, 1.4, m.thickness] }, mass: 0, position: [mx, terrain.heightAt(mx, mz) + 1.2, mz], quaternion: yawQ(Math.atan2(-(z1 - z0), x1 - x0)), friction: 0.7 }));
      }
      else {
        const cs = Math.cos(s.yaw), sn = Math.sin(s.yaw), y0 = sec.group.position[1];
        for (const b of m.solids) { const lx = (b.x0 + b.x1) / 2, lz = (b.z0 + b.z1) / 2; add(physics.addBody({ shape: { type: 'box', half: [(b.x1 - b.x0) / 2, (b.y1 - b.y0) / 2, (b.z1 - b.z0) / 2] }, mass: 0, position: [s.x + lx * cs + lz * sn, y0 + (b.y0 + b.y1) / 2, s.z - lx * sn + lz * cs], quaternion: yawQ(s.yaw), friction: 0.7 })); }
        if (!m.solids.length && m.radius > 0) add(physics.addBody({ shape: { type: 'capsule', radius: m.radius, halfHeight: 1.2 }, mass: 0, position: [s.x, y0 + 1.4, s.z], friction: 0.7 }));
      }
    }
  };
  /** A car hit a prop: a fence or wall section becomes loose planks or stones, a lamp post or sign falls over (a dynamic body carrying its mesh). */
  const breakSection = (l: LiveP, sec: Section, pt: [number, number, number], vel: [number, number, number]) => {
    if (sec.broken) return;
    sec.broken = true; dropSection(sec);
    const s = l.site, sp = Math.hypot(vel[0], vel[2]);
    const kick = (): [number, number, number] => [vel[0] * 0.55 + (Math.random() - 0.5) * 4, 2 + Math.random() * 3 + sp * 0.1, vel[2] * 0.55 + (Math.random() - 0.5) * 4];
    if (s.kind === 'fence' || s.kind === 'wall') {
      engine.scene.remove(sec.group);
      const segs = sec.model.segs;
      segs.forEach(([x0, z0, x1, z1], i) => {
        const len = Math.hypot(x1 - x0, z1 - z0), mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, my = terrain.heightAt(mx, mz) + 1.5, yaw = Math.atan2(-(z1 - z0), x1 - x0);
        const pieces = s.kind === 'fence' ? 2 : 3;
        for (let k = 0; k < pieces; k++) {
          const half: [number, number, number] = s.kind === 'fence' ? [len / 2, 0.17, 0.12] : [0.75, 0.6, 0.7];
          const off = s.kind === 'fence' ? 0 : (k - 1) * 1.3, ox = (x1 - x0) / len * off, oz = (z1 - z0) / len * off;
          const mesh = s.kind === 'fence' ? new Mesh(boxGeometry(half[0] * 2, half[1] * 2, half[2] * 2), plankMat) : new Mesh(new Geometry(generateRock(s.seed + i * 3 + k, { detail: 0 })), propMat.stone);
          if (s.kind === 'wall') mesh.scale = [1.1, 0.9, 1]; mesh.castShadow = true;
          engine.scene.add(mesh);
          const body = physics.addBody({ shape: { type: 'box', half }, mass: s.kind === 'fence' ? 2.5 : 6, position: [mx + ox, my + (s.kind === 'fence' ? (k ? 0.5 : -0.4) : 0.4 * k), mz + oz], quaternion: yawQ(yaw), velocity: kick(), angularVelocity: [(Math.random() - 0.5) * 5, (Math.random() - 0.5) * 3, (Math.random() - 0.5) * 5], friction: 0.7, mesh, meshOffset: s.kind === 'wall' ? [0, -0.35, 0] : [0, 0, 0] });
          debris.push({ body, node: mesh });
        }
      });
    } else {                                                                   // a post: the whole prop is now one falling body
      const top = sec.model.solids[0]?.y1 ?? 6, g = sec.group, cs = Math.cos(s.yaw), sn = Math.sin(s.yaw);
      void cs; void sn;
      const body = physics.addBody({ shape: { type: 'box', half: [0.35, top / 2, 0.35] }, mass: 8, position: [s.x, g.position[1] + top / 2, s.z], quaternion: yawQ(s.yaw), friction: 0.6, mesh: g as unknown as Mesh, meshOffset: [0, top / 2, 0] });
      body.applyImpulse([vel[0] * 3, 2, vel[2] * 3], [s.x, g.position[1] + top * 0.85, s.z]);
      debris.push({ body, node: g });
    }
    engine.effects.dust?.(pt, 2);
    while (debris.length > 60) { const o = debris.shift()!; physics.removeBody(o.body); engine.scene.remove(o.node as Mesh); }
  };
  const pendingBreaks: { l: LiveP; s: Section; pt: [number, number, number]; vel: [number, number, number] }[] = [];
  { const prev = physics.onContact; physics.onContact = (a, b, pt, speed) => {
    prev?.(a, b, pt, speed);
    if (speed < 6) return;
    const oa = bodyOwner.get(a), ob = bodyOwner.get(b), owner = oa ?? ob;
    if (!owner) return;
    const other = oa ? b : a;
    if (other.invMass <= 0 || 1 / other.invMass < 10 || bodyOwner.has(other)) return;          // only something heavy and moving breaks it
    pendingBreaks.push({ l: owner.l, s: owner.s, pt, vel: [other.velocity[0], other.velocity[1], other.velocity[2]] });
  }; }
  const propFocus = (l: LiveP, fx: number, fz: number) => Math.hypot(l.site.x - fx, l.site.z - fz);
  const syncProps = (fx: number, fz: number) => {
    const sites = gen.props(), keys = new Set<string>();
    let madeP = 0;                                                           // a few new props per call
    for (const s of sites) {
      keys.add(s.key);
      const dist = Math.hypot(s.x - fx, s.z - fz);
      let l = liveP.get(s.key);
      if (!l && dist < 420 && madeP < 4) { madeP++; l = makeProp(s); liveP.set(s.key, l); }
      if (!l) continue;
      if (dist < 140) propBodies(l);
      else if (dist > 190) for (const sec of l.sections) dropSection(sec);
    }
    for (const [k, l] of liveP) if (!keys.has(k) || propFocus(l, fx, fz) > 650) { for (const sec of l.sections) { dropSection(sec); if (!sec.broken) engine.scene.remove(sec.group); } liveP.delete(k); }
    // the three nearest standing lamps glow at night
    const lamps = nightNow ? [...liveP.values()].filter((l) => l.site.kind === 'lamp' && !l.sections[0].broken && propFocus(l, fx, fz) < 75).sort((a, b) => propFocus(a, fx, fz) - propFocus(b, fx, fz)).slice(0, 3) : [];
    while (lampLights.length > lamps.length) engine.scene.remove(lampLights.pop()!);
    lamps.forEach((l, i) => { const s = l.site, p: [number, number, number] = [s.x + Math.sin(s.yaw) * 1.9, l.sections[0].group.position[1] + 7.1, s.z + Math.cos(s.yaw) * 1.9]; if (!lampLights[i]) { lampLights[i] = new PointLight(p, 0xffd49a, 34, 30); engine.scene.add(lampLights[i]); } else lampLights[i].position = p; });
  };
  /** Push a walker's circle out of fences, walls, lamp posts, signs, wells (broken ones are gone). */
  const collideProps = (x: number, z: number, r = 0.9, h = 0): [number, number] => {          // h = the height of the mover above the ground (a drone): a low wall does not stop it above its top
    for (const l of liveP.values()) {
      const s = l.site;
      for (const sec of l.sections) {
        if (sec.broken) continue;
        const m = sec.model;
        if (m.segs.length) {
          if (h > 4.8) continue;                                                              // fences and stone walls are about 4 cells high
          for (const [x0, z0, x1, z1] of m.segs) {
            const dx = x1 - x0, dz = z1 - z0, len2 = dx * dx + dz * dz || 1, u = Math.max(0, Math.min(1, ((x - x0) * dx + (z - z0) * dz) / len2)), cx = x0 + dx * u, cz = z0 + dz * u, d = Math.hypot(x - cx, z - cz), lim = m.thickness + r;
            if (d < lim && d > 1e-6) { x = cx + (x - cx) / d * lim; z = cz + (z - cz) / d * lim; }
          }
        } else if (Math.hypot(x - s.x, z - s.z) < 8) {
          if (m.solids.length) {
            const cs = Math.cos(s.yaw), sn = Math.sin(s.yaw);
            let lx = (x - s.x) * cs - (z - s.z) * sn, lz = (x - s.x) * sn + (z - s.z) * cs;
            for (const b of m.solids) {
              if (h > b.y1 + 0.5) continue;
              const px = Math.min(Math.max(lx, b.x0), b.x1), pz = Math.min(Math.max(lz, b.z0), b.z1), dd = Math.hypot(lx - px, lz - pz);
              if (dd < r && dd > 1e-6) { lx = px + (lx - px) / dd * r; lz = pz + (lz - pz) / dd * r; }
            }
            x = s.x + lx * cs + lz * sn; z = s.z - lx * sn + lz * cs;
          } else if (m.radius > 0 && h < 8) { const d = Math.hypot(x - s.x, z - s.z), lim = m.radius + r; if (d < lim && d > 1e-6) { x = s.x + (x - s.x) / d * lim; z = s.z + (z - s.z) / d * lim; } }
        }
      }
    }
    return [x, z];
  };
  const runBreaks = () => { while (pendingBreaks.length) { const p = pendingBreaks.shift()!; breakSection(p.l, p.s, p.pt, p.vel); } };

  await loadStep('Waking the villagers', 0.82);
  // ---------------------------------------------------------------------------------------------------------------- LIFE: villagers you can talk to, wild animals
  // Each house has one or two villagers (a seeded name, job and temper; src/world/life.ts): by day they wander near home, in the evening or the rain they walk to their door, open it and
  // go in, in the morning they come out. E near one starts a conversation (keys 1-7 pick a topic). Deer graze in herds and bolt when you or a fast car come near, rabbits hop,
  // birds circle over the trees, ducks paddle on the lakes.
  const lifeMat = new Material({ color: 0xffffff, roughness: 0.85 });
  const eq = (x: number, y: number, z: number): [number, number, number, number] => {
    const cx = Math.cos(x / 2), sx = Math.sin(x / 2), cy = Math.cos(y / 2), sy = Math.sin(y / 2), cz = Math.cos(z / 2), sz = Math.sin(z / 2);
    return [sx * cy * cz + cx * sy * sz, cx * sy * cz - sx * cy * sz, cx * cy * sz + sx * sy * cz, cx * cy * cz - sx * sy * sz];
  };
  interface Rig { group: Group; nodes: Record<string, Mesh>; root: string; base: Record<string, [number, number, number]>; skin?: Mesh[]; tiers?: Mesh[][]; tier?: number; nearOn?: boolean }
  const makeRig = (def: Parameters<typeof meshesFromModel>[0], root: string, scale = 1, skinned = false, materials: Record<string, Material> = { paint: lifeMat }): Rig => {
    const vis = meshesFromModel(def, { materials, nested: true, skinned, root }), group = new Group();
    const nodes = vis.nodes!; group.add(vis.body); group.scale = [scale, scale, scale];
    for (const m of Object.values(nodes)) m.castShadow = true;
    engine.scene.add(group);
    const base: Rig['base'] = {}; for (const [k, m] of Object.entries(nodes)) base[k] = [m.position[0], m.position[1], m.position[2]];
    const skin = nodes[root].children.filter((c): c is Mesh => (c as Mesh).skeleton != null);
    return { group, nodes, root, base, skin: skinned ? skin : undefined };
  };
  const placeRig = (rig: Rig, x: number, y: number, z: number, heading: number, visible = true) => { rig.group.position = [x, y, z]; rig.group.quaternion = yawQ(heading); rig.group.visible = visible; };
  const applyPose = (rig: Rig, pose: Pose) => {
    for (const [k, v] of Object.entries(pose)) { if (k.startsWith('_')) continue; const n = rig.nodes[k]; if (n) n.quaternion = eq(v[0], v[1], v[2]); }
    const bob = pose._bob?.[0] ?? 0, up = pose._y?.[0] ?? 0, root = rig.nodes[rig.root], b = rig.base[rig.root];
    root.position = [b[0], b[1] + bob + up, b[2]];
  };

  // ---- villagers
  interface LiveN { npc: Npc; rig: Rig; b: LiveB; village: string; rag?: RigRagdoll; look?: VillagerLook; face?: PersonFace; anim?: PersonAnimator; cool?: number }
  const liveN: LiveN[] = [];
  let talking: LiveN | null = null;
  const nearestSite = (x: number, z: number, skip = 0): [number, number] | null => { let best: [number, number] | null = null, bd = Infinity; for (const s of gen.sites()) { const d = Math.hypot(s[0] - x, s[1] - z); if (d >= skip && d < bd) { bd = d; best = s; } } return best; };
  const npcGround = (x: number, z: number) => { let h = terrain.heightAt(x, z); for (const l of liveB.values()) if (l.b.near(x, z, 2)) { const f = l.b.floorAt(x, z, h + 0.6); if (f !== null) h = f; } return h; };
  const npcCollide = (x: number, z: number): [number, number] => { const gy = terrain.heightAt(x, z); for (const l of liveB.values()) if (l.b.near(x, z, 3)) [x, z] = l.b.collide(x, z, 0.9, gy); return collideProps(x, z, 0.8); };
  // villagers are the sculpted person at low detail (one model per look, shared); `?people=old` keeps the box-built people
  const oldPeople = q.get('people') === 'old', villagerModels = new Map<string, ReturnType<typeof sculptPerson>>();
  type VillagerLook = { skin?: number; shirt?: number; trousers?: number; hair?: number | null; boots?: number; beard?: boolean };
  const villagerModel = (lk: VillagerLook, lod: 'low' | 'medium' = 'low') => {
    const key = lod + [lk.skin, lk.shirt, lk.trousers, lk.hair, lk.boots, lk.beard].join(',');
    let m = villagerModels.get(key);
    if (!m) { m = sculptPerson({ outfit: 'casual', lod, face: true, skin: lk.skin, shirt: lk.shirt, trousers: lk.trousers, hair: lk.hair, shoes: lk.boots, beard: lk.beard ? 'short' : 'stubble' }); villagerModels.set(key, m); }
    return m;
  };
  // the sculpted people's materials by part-name kind (the first word of the part name): pored skin, woven cloth, leather shoes, matte hair, wet eyes; the vertex colours carry the tints
  const peopleMats: Record<string, Material> = (() => {
    const skin = proceduralMaterial(d, 'skin', { color: 0xffffff, tile: 0.4, bump: 0.25, roughness: 0.92 }), cloth = proceduralMaterial(d, 'cloth', { color: 0xffffff, tile: 0.55, bump: 0.6, roughness: 1 });
    const wet = new Material({ color: 0xffffff, roughness: 0.15 });
    return { paint: lifeMat, skin, face: skin, hand: skin, foot: skin, shirt: cloth, trousers: cloth, shorts: cloth, shoe: proceduralMaterial(d, 'leather', { color: 0xffffff, tile: 0.5, bump: 1.0, roughness: 0.75 }), hair: new Material({ color: 0xffffff, roughness: 0.88 }), eyeWhite: wet, eyeIris: wet, eyePupil: wet };
  })();
  // distance detail in two tiers: low (shared, built at spawn) and medium within 14 m or in conversation (the mid model is the detailed one: eyes, hands, folds). Medium is built in a Web Worker the first time
  // somebody needs them (no hitch) and reuse the rig's skeleton: their skinned meshes are re-parented to the root and share the existing `Skeleton`. Hysteresis stops flicker at the edges.
  const TIERS = [Infinity, 45], HYST = [0, 10], LODS = ['low', 'medium'] as const;
  let personWorker: Worker | null = null; const wq = new Map<number, (m: ReturnType<typeof sculptPerson>) => void>(); let wid = 1;
  const buildAsync = (opts: Parameters<typeof sculptPerson>[0]) => new Promise<ReturnType<typeof sculptPerson>>((res) => {
    personWorker ??= (() => { const w = new Worker(new URL('./personWorker.ts', import.meta.url), { type: 'module' }); w.onmessage = (e) => { wq.get(e.data.id)?.(e.data.model); wq.delete(e.data.id); }; return w; })();
    const id = wid++; wq.set(id, res); personWorker.postMessage({ id, opts });
  });
  const tierModels = new Map<string, ReturnType<typeof sculptPerson> | 'pending'>();
  // ask the worker for a look's model at a tier (once); at spawn this runs for the medium model so it is ready long before you walk up to the villager
  const requestTier = (lk: VillagerLook, want: number): ReturnType<typeof sculptPerson> | 'pending' => {
    const key = LODS[want] + [lk.skin, lk.shirt, lk.trousers, lk.hair, lk.boots, lk.beard].join(','), have = tierModels.get(key);
    if (have !== undefined) return have;
    tierModels.set(key, 'pending');
    void buildAsync({ outfit: 'casual', lod: LODS[want], ao: false, face: true, skin: lk.skin, shirt: lk.shirt, trousers: lk.trousers, hair: lk.hair, shoes: lk.boots, beard: lk.beard ? 'short' : 'stubble' }).then((m) => tierModels.set(key, m));
    return 'pending';
  };
  const villagerLod = (n: LiveN, d: number) => {
    const rig = n.rig; if (!n.look || !rig.skin) return;
    const cur = rig.tier ?? 0;
    const want = d < TIERS[1] + (cur >= 1 ? HYST[1] : 0) || talking === n ? 1 : 0;
    if (want === cur) return;
    rig.tiers ??= [rig.skin];
    if (!rig.tiers[want]) {                                                                              // not built yet: ask the worker once, keep the current tier meanwhile
      const have = requestTier(n.look, want);
      if (have === 'pending') return;
      const vis = meshesFromModel(have, { materials: peopleMats, nested: true, skinned: true, root: rig.root }), skel = rig.skin[0].skeleton;
      const ms = vis.nodes![rig.root].children.filter((c): c is Mesh => (c as Mesh).skeleton != null);
      for (const m of ms) { vis.nodes![rig.root].remove(m); m.skeleton = skel; m.castShadow = true; m.visible = false; rig.nodes[rig.root].add(m); }
      rig.tiers[want] = ms;
    }
    rig.tier = want; rig.nearOn = want > 0;
    rig.tiers.forEach((ms, t) => { for (const m of ms ?? []) m.visible = t === want; });
  };
  // a villager's low body is sculpted in the worker (about 250 ms each on the main thread: a house coming into range was a half-second hitch); the spawn is finished when the model arrives
  const npcQueue: { lk: VillagerLook; b: LiveB; finish: () => void }[] = [];
  let playerSpeed = 0;
  const drainNpcs = () => {
    for (let i = 0; i < npcQueue.length; i++) {
      const w = npcQueue[i];
      if (![...liveB.values()].includes(w.b)) { npcQueue.splice(i--, 1); continue; }                // the building went away meanwhile
      if (playerSpeed > 40 || Math.hypot(w.b.site.x - lastPlayer[0], w.b.site.z - lastPlayer[1]) > 240) continue;     // fast (the drone) or far away: nobody sees them (hidden beyond 260 m) and a rig costs 60 ms to make, so they wait until you slow down or come near
      const have = requestTier(w.lk, 0);
      if (have === 'pending') continue;
      npcQueue.splice(i, 1);
      villagerModels.set('low' + [w.lk.skin, w.lk.shirt, w.lk.trousers, w.lk.hair, w.lk.boots, w.lk.beard].join(','), have);
      w.finish();
      return;                                                                                       // one per frame
    }
  };
  const spawnNpcs = (l: LiveB) => {
    if (l.b.plan.kind === 'shed') return;
    const count = l.b.plan.kind === 'barn' ? 1 : 1 + (Math.sin(l.site.seed * 12.9) > 0.2 ? 1 : 0), dm = l.b.model.doors[0];
    if (!dm) return;
    const out = l.b.toWorld(dm.at[0], dm.at[2] + 3.5), inn = l.b.toWorld(dm.at[0], dm.at[2] - 3), site = nearestSite(l.site.x, l.site.z), village = site ? villageName(site[0] * 7 + site[1]) : 'the settlement';
    for (let i = 0; i < count; i++) {
      const persona = makePersona(l.site.seed * 7 + i * 131 + 3, l.b.plan.kind === 'barn' ? 'farmer' : undefined);
      const night = clock.time >= 19.5 || clock.time < 6.5, a = persona.seed % 6.28, start: [number, number] = night ? inn : [out[0] + Math.cos(a) * (4 + i * 5), out[1] + Math.sin(a) * (4 + i * 5)];
      const npc = new Npc(persona, [l.site.x, l.site.z], out, inn, start);
      if (night) npc.state = 'inside';
      const lk = persona.look;
      const finish = () => {
      const rig = makeRig(oldPeople
        ? lowPolyPerson({ seed: persona.seed, skin: lk.skin, coat: lk.shirt, pants: lk.trousers, hair: lk.hair, boots: lk.boots, hat: lk.hat, hatColor: lk.hatColor, apron: lk.apron, beard: lk.beard })
        : villagerModel(lk), 'pelvis', lk.scale ?? 1, true, oldPeople ? undefined : peopleMats);
      liveN.push({ npc, rig, b: l, village, look: oldPeople ? undefined : lk, face: oldPeople ? undefined : new PersonFace(persona.seed), anim: oldPeople ? undefined : new PersonAnimator(persona.seed) });
      if (!oldPeople) requestTier(lk, 1);
      };
      if (oldPeople) finish(); else { requestTier(lk, 0); npcQueue.push({ lk, b: l, finish }); }
    }
  };
  const dropNpcs = (l: LiveB) => { for (let i = liveN.length - 1; i >= 0; i--) if (liveN[i].b === l) { if (talking === liveN[i]) closeDialogue(); liveN[i].rag?.dispose(); engine.scene.remove(liveN[i].rig.group); liveN.splice(i, 1); } };

  // ---- the conversation panel (keys 1-7, Esc or the last topic to leave)
  const dlg = document.createElement('div');
  dlg.style.cssText = 'position:fixed;left:50%;bottom:34px;transform:translateX(-50%);width:min(780px,92vw);background:rgba(24,20,14,0.95);border:1px solid #9a8658;border-radius:6px;padding:16px 22px 14px;color:#e8dcc0;font:16px/1.5 Georgia,serif;display:none;z-index:20;box-shadow:0 8px 30px rgba(0,0,0,0.55)';
  const dlgName = document.createElement('div'); dlgName.style.cssText = 'font-size:20px;color:#f0d890;letter-spacing:0.04em;margin-bottom:6px;border-bottom:1px solid #5a4c30;padding-bottom:4px';
  const dlgText = document.createElement('div'); dlgText.style.cssText = 'min-height:3.2em;margin:8px 0 12px;font-size:18px';
  const dlgTopics = document.createElement('div'); dlgTopics.style.cssText = 'display:flex;flex-direction:column;gap:3px;font-size:15px;color:#cdbf9c';
  dlg.append(dlgName, dlgText, dlgTopics); document.body.appendChild(dlg);
  const dialogueCtx = (n: LiveN) => {
    const home = n.npc.home, site = nearestSite(home[0], home[1]), other = site ? nearestSite(site[0], site[1], 120) : null;
    const houses = gen.buildings().filter((b) => site && Math.hypot(b.x - site[0], b.z - site[1]) < 150).length;
    const lk = gen.lakes().map((l) => ({ l, d: Math.hypot(l.x - home[0], l.z - home[1]) })).sort((a, b) => a.d - b.d)[0];
    return {
      hour: clock.time, weather: clock.weather, village: n.village, houses,
      otherVillage: other && site ? { name: villageName(other[0] * 7 + other[1]), dir: compassWord(site[0], site[1], other[0], other[1]), metres: Math.round(Math.hypot(other[0] - site[0], other[1] - site[1]) * 0.5 / 10) * 10 } : null,
      water: lk && lk.d < 400 ? { dir: compassWord(home[0], home[1], lk.l.x, lk.l.z), metres: Math.round(lk.d * 0.5 / 10) * 10, kind: lk.l.r > 50 ? 'a lake' : 'a pond' } : null,
    };
  };
  // THE VOICE: a villager's mumble follows the same syllables as the lips (PersonFace.say returns its layout); the pitch comes from the person (age, a seed), the mood from their temper, and it is a 3D sound at their mouth
  const speakLine = (n: LiveN, line: string) => {
    const lay = n.face?.say(line); if (!lay) return;
    const p = n.npc.persona, r = ((p.seed * 9301 + 49297) % 233280) / 233280, mood = p.temper === 'gruff' ? 'angry' : p.temper === 'cheerful' || p.temper === 'chatty' ? 'excited' : p.temper === 'shy' ? 'sad' : 'calm';
    engine.audio.speak(lay, { voice: n, pitch: (p.age === 'old' ? 0.92 : p.age === 'young' ? 1.12 : 1) * (100 + r * 120), mood, at: [n.npc.x, n.npc.y + 1.6, n.npc.z], muffled: 0.4 });
  };
  const showTopics = (n: LiveN) => {
    dlgTopics.innerHTML = '';
    TOPICS.forEach((tp, i) => { const b = document.createElement('div'); b.textContent = (i + 1) + '.  ' + tp.label; b.style.cssText = 'cursor:pointer;padding:2px 6px;border-radius:3px'; b.onmouseenter = () => { b.style.background = '#3a3220'; }; b.onmouseleave = () => { b.style.background = ''; }; b.onclick = () => pickTopic(i); dlgTopics.appendChild(b); });
    void n;
  };
  const pickTopic = (i: number) => {
    if (!talking) return;
    const tp = TOPICS[i]; if (!tp) return;
    if (tp.id === 'bye') { const line = answer(talking.npc.persona, 'bye', dialogueCtx(talking)); dlgText.textContent = '"' + line + '"'; speakLine(talking, line); const n = talking; setTimeout(() => { if (talking === n) closeDialogue(); }, 1400); return; }
    { const line = answer(talking.npc.persona, tp.id, dialogueCtx(talking)); dlgText.textContent = '"' + line + '"'; speakLine(talking, line); }
  };
  const openDialogue = (n: LiveN) => {
    talking = n; n.npc.talk(true);
    const dx = n.npc.x - fps.x, dz = n.npc.z - fps.z; fps.yaw = Math.atan2(dx, dz); fps.pitch = 0.02; fps.update(0);
    dlgName.textContent = n.npc.persona.name + '  \u2014  ' + n.npc.persona.job;
    { const line = greeting(n.npc.persona, dialogueCtx(n)); dlgText.textContent = '"' + line + '"'; speakLine(n, line); }
    showTopics(n); dlg.style.display = 'block';
  };
  function closeDialogue() { engine.audio.stopSpeaking(); if (talking) talking.npc.talk(false); talking = null; dlg.style.display = 'none'; }
  const nearestNpc = (x: number, z: number, range: number): LiveN | null => { let best: LiveN | null = null, bd = range; for (const n of liveN) { if (n.npc.hidden || n.rag) continue; const d = Math.hypot(n.npc.x - x, n.npc.z - z); if (d < bd) { bd = d; best = n; } } return best; };
  dropNpcsHook = dropNpcs;
  const interactHint = ui.text('', { anchor: 'bottom', y: 96, size: 18, bold: true });

  // ---- wild animals, spawned from the world's cells while you are near
  interface LiveA { a: Animal; rig: Rig; cell: string }
  const liveA: LiveA[] = [];
  const spawnedCells = new Set<string>();
  const ACELL = 200;
  const poseOf = (a: Animal): Pose => a.species === 'deer' ? poseDeer(a.cycle, a.speed01, a.state, clock.time * 5 + a.seed) : a.species === 'rabbit' ? poseRabbit(a.cycle, a.speed01, a.state, performance.now() / 1000 + a.seed) : a.species === 'bird' ? poseBird(a.cycle, a.speed01, a.state, performance.now() / 1000) : poseDuck(a.cycle, a.speed01, a.state, performance.now() / 1000 + a.seed);
  const makeAnimal = (a: Animal, cell: string) => {
    const def = a.species === 'deer' ? lowPolyDeer({ antlers: a.seed % 3 === 0 }) : a.species === 'rabbit' ? lowPolyRabbit({ tone: [0x8a7258, 0x9a8a78, 0x6a5a48][a.seed % 3] }) : a.species === 'bird' ? lowPolyBird({ tone: [0x3a3630, 0x5a4a3a, 0x2a3040][a.seed % 3] }) : lowPolyDuck({ drake: a.seed % 2 === 0 });
    const rig = makeRig(def, 'body', a.species === 'deer' ? 0.95 + (a.seed % 5) * 0.03 : 1);
    liveA.push({ a, rig, cell });
  };
  // making a rig takes about 3 ms (a herd would be one 30 ms hitch): animals are queued and built a few ms per frame
  const rigQueue: { a: Animal; cell: string }[] = [];
  const addAnimal = (a: Animal, cell: string) => { rigQueue.push({ a, cell }); };
  const drainRigs = () => { const t0 = performance.now(); while (rigQueue.length && performance.now() - t0 < 3) { const r = rigQueue.shift()!; makeAnimal(r.a, r.cell); } };
  const spawnCell = (cx: number, cz: number) => {
    const key = cx + ',' + cz;
    if (spawnedCells.has(key) || liveA.length + rigQueue.length > 110) return;
    spawnedCells.add(key);
    const h = (s: number, k = 0) => { const v = Math.sin((cx * 127.1 + cz * 311.7 + s * 74.7 + k * 19.19)) * 43758.5453; return v - Math.floor(v); };
    const ok = (x: number, z: number) => gen.mask(x, z) === 0 && waterDepth(x, z) <= 0 && terrain.normalAt(x, z)[1] > 0.85;
    const place = (s: number, k: number): [number, number] => [(cx + 0.15 + h(s, k) * 0.7) * ACELL, (cz + 0.15 + h(s, k + 7) * 0.7) * ACELL];
    if (h(1) < 0.34) {                                                                          // a herd of deer
      const [x, z] = place(1, 0);
      if (ok(x, z)) { const n = 3 + Math.floor(h(2) * 3); let leader: Animal | null = null; for (let i = 0; i < n; i++) { const dr: Animal = new Animal('deer', Math.floor(h(3, i) * 1000) + i, x + (h(4, i) - 0.5) * 14, z + (h(5, i) - 0.5) * 14, null, leader); if (!leader) leader = dr; addAnimal(dr, key); } }
    }
    if (h(6) < 0.5) {                                                                           // rabbits in the meadow
      const [x, z] = place(6, 3);
      if (ok(x, z)) { const n = 1 + Math.floor(h(7) * 3); for (let i = 0; i < n; i++) addAnimal(new Animal('rabbit', Math.floor(h(8, i) * 1000) + i, x + (h(9, i) - 0.5) * 8, z + (h(10, i) - 0.5) * 8), key); }
    }
    if (h(11) < 0.42) {                                                                         // a flock circling above the trees
      const [x, z] = place(11, 5), n = 4 + Math.floor(h(12) * 5), c = { x, z, r: 25 + h(13) * 30 };
      for (let i = 0; i < n; i++) addAnimal(new Animal('bird', Math.floor(h(14, i) * 1000) + i, x + Math.sin(i) * c.r, z + Math.cos(i) * c.r, c), key);
    }
    for (const l of gen.lakes()) if (Math.floor(l.x / ACELL) === cx && Math.floor(l.z / ACELL) === cz && l.r > 14) {   // ducks on the water
      const n = 2 + Math.floor(h(15, l.seed) * 4);
      for (let i = 0; i < n; i++) { const a = new Animal('duck', Math.floor(h(16, i + l.seed) * 1000) + i, l.x + (h(17, i) - 0.5) * l.r, l.z + (h(18, i) - 0.5) * l.r, { x: l.x, z: l.z, r: l.r }); a.alt = l.level + 0.15; addAnimal(a, key); }
    }
  };
  let lastPlayer: [number, number] = [0, 0];
  const updateLife = (dt: number, fx: number, fz: number) => {
    tm('life.rigs', drainRigs);
    tm('life.npcs', drainNpcs);
    const speedP = dt > 0 ? Math.hypot(fx - lastPlayer[0], fz - lastPlayer[1]) / dt : 0; lastPlayer = [fx, fz]; playerSpeed = speedP;
    const hour = clock.time;
    // villagers
    for (const n of liveN) {
      if (n.rag) { n.rag.sync(); continue; }                                                     // shot: the ragdoll drives the rig now
      if (Math.hypot(n.npc.x - fx, n.npc.z - fz) > 260) { n.rig.group.visible = false; continue; }
      n.npc.update(dt, { ground: npcGround, water: waterDepth, collide: npcCollide, hour, weather: clock.weather, player: [fx, fz], door: (open) => { if (n.b.b.open[0] !== open) n.b.b.open[0] = open; } });
      const tk = talking === n;
      placeRig(n.rig, n.npc.x, n.npc.y, n.npc.z, n.npc.heading, !n.npc.hidden);
      villagerLod(n, Math.hypot(n.npc.x - fx, n.npc.z - fz));
      const tNow = performance.now() / 1000 + n.npc.persona.seed;
      {                                                                                            // turn to a car or a runner that is close
        const gd = Math.hypot(fx - n.npc.x, fz - n.npc.z);
        n.cool = (n.cool ?? 0) - dt;
        if (n.anim && n.cool <= 0 && !n.anim.reacting && !tk && n.npc.state !== 'inside') {
          if (speedP > 9 && gd < 16) { n.npc.alert(fx, fz, 1.8); if (gd < 4) n.anim.trigger('flinch', 0.5); n.cool = 8; }
        }
      }
      let f: ReturnType<PersonFace['update']> | null = null;
      if (n.face && n.rig.tier) {                                                                  // the face is rigged on the medium model: look at the player when near or talking, blink, move the jaw to speech
        const dx = fx - n.npc.x, dz = fz - n.npc.z, dist = Math.hypot(dx, dz);
        let yaw = Math.atan2(dx, dz) - n.npc.heading; yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
        const near = tk || n.npc.alerted ? 1 : Math.max(0, 1 - dist / 9) * (Math.abs(yaw) < 2.0 ? 1 : 0);
        f = n.face.update(dt, { lookYaw: yaw, lookPitch: tk ? 0.05 : 0, lookWeight: near, talking: tk && !n.face.speaking });
      }
      const pose = n.anim
        ? n.anim.update(dt, { cycle: n.npc.cycle, speed01: n.npc.speed01, heading: n.npc.heading, talking: tk, speech: f ? Math.max(0, (f.jaw + 0.05) / 0.2) : 0 })
        : poseVillager(n.npc.cycle, n.npc.speed01, tk, tNow);
      if (f) { pose.head[0] += f.headPitch; pose.head[1] += f.headYaw; Object.assign(pose, f.pose); }
      applyPose(n.rig, pose);
    }
    // animals
    const threats = [{ x: fx, z: fz, speed: speedP }, { x: car.chassis.position[0], z: car.chassis.position[2], speed: Math.abs(car.speed) }];
    const aenv = { ground: (x: number, z: number) => terrain.heightAt(x, z), water: waterDepth, threats, hour };
    for (const e of liveA) {
      const d = Math.hypot(e.a.x - fx, e.a.z - fz);
      if (d > 220) { e.rig.group.visible = false; if (e.a.species === 'bird') e.a.update(dt, aenv); continue; }       // beyond 220 m an animal is a speck: not drawn (every rig mesh costs a uniform upload per frame); birds keep flying so the flock is where it should be
      e.a.update(dt, aenv);
      placeRig(e.rig, e.a.x, e.a.species === 'duck' ? e.a.alt : e.a.y, e.a.z, e.a.heading, true);
      applyPose(e.rig, poseOf(e.a));
    }
  };
  const syncLife = (fx: number, fz: number) => {
    const c0x = Math.floor(fx / ACELL), c0z = Math.floor(fz / ACELL);
    const t0 = performance.now();                                                                  // a time slice: cells that do not fit are made on the next call (16 frames on), not in one 300 ms hitch
    tm('sl.cells', () => { for (let dz = -2; dz <= 2 && performance.now() - t0 < 6; dz++) for (let dx = -2; dx <= 2 && performance.now() - t0 < 6; dx++) spawnCell(c0x + dx, c0z + dz); });
    for (let i = liveA.length - 1; i >= 0; i--) { const e = liveA[i]; if (Math.hypot(e.a.x - fx, e.a.z - fz) > 700) { engine.scene.remove(e.rig.group); liveA.splice(i, 1); } }
    for (const k of [...spawnedCells]) { const [x, z] = k.split(',').map(Number); if (Math.hypot((x + 0.5) * ACELL - fx, (z + 0.5) * ACELL - fz) > 900) spawnedCells.delete(k); }
    // villagers belong to the buildings that are live
    tm('sl.villagers', () => {
    for (const l of liveB.values()) if (!liveN.some((n) => n.b === l) && !l.b.model.doors.length === false && !(l as unknown as { npcsDone?: boolean }).npcsDone) { (l as unknown as { npcsDone: boolean }).npcsDone = true; spawnNpcs(l); }
    });
  };

  // standing trees are solid: circles round the trunks near the walker (pushed out of by the controller) and static capsule bodies near the car
  const circles: { x: number; z: number; r: number }[] = [];
  /** The car is solid for people on foot: a box round the body (an oriented rectangle on the ground, the walker or villager is pushed out of it the short way). Not while you drive it, and not from the roof up. */
  const collideCar = (x: number, z: number, r: number, feetY: number): [number, number] => {
    if (mode === 'drive') return [x, z];
    const p = car.chassis.position, q = car.chassis.quaternion;
    if (feetY > p[1] + 3.8) return [x, z];
    const fx0 = 2 * (q[0] * q[2] + q[3] * q[1]), fz0 = 1 - 2 * (q[0] * q[0] + q[1] * q[1]), fl = Math.hypot(fx0, fz0) || 1, fx = fx0 / fl, fz = fz0 / fl;
    const hx = 2.0 + r, hz = 4.8 + r, ox = x - p[0], oz = z - p[2];
    let lx = ox * fz - oz * fx, lz = ox * fx + oz * fz;
    if (Math.abs(lx) >= hx || Math.abs(lz) >= hz) return [x, z];
    if (hx - Math.abs(lx) < hz - Math.abs(lz)) lx = Math.sign(lx || 1) * hx; else lz = Math.sign(lz || 1) * hz;
    return [p[0] + lx * fz + lz * fx, p[2] - lx * fx + lz * fz];
  };
  const collide = (x: number, z: number): [number, number] => {
    for (const c of circles) { const dx = x - c.x, dz = z - c.z, d = Math.hypot(dx, dz), m = c.r + 0.7; if (d < m && d > 1e-6) { x = c.x + (dx / d) * m; z = c.z + (dz / d) * m; } }
    [x, z] = collideBuildings(x, z);
    [x, z] = collideCar(x, z, 0.7, fps.feetY);
    return collideProps(x, z);
  };
  const fps = new FpsController(canvas, engine.camera, collide, { enabled: false });
  fps.input = engine.input;
  fps.ground = groundHere;
  if (mode === 'walk') { const cp0 = car.chassis.position; fps.x = cp0[0] + 3.4; fps.z = cp0[2]; fps.yaw = 0; fps.pitch = 0; fps.enable(); }      // players start on their feet beside the car

  await loadStep('Loading the rifle', 0.92);
  // ---------------------------------------------------------------------------------------------------------------- COMBAT: G takes out a rifle (walk mode), click fires, right mouse aims
  // The engine's combat pieces working together: WorldQuery (one ray against terrain, walls, trees and people), Viewmodel (the gun in your hands, drawn in the overlay so it never clips a wall),
  // Decals (holes and blood), Effects (flash, sparks, dust, blood), Sfx.gunshot and RigRagdoll (a villager you hit falls as 11 rigid bodies). Copy this block for hit reactions in a game.
  const worldQ = new WorldQuery().addTerrain(terrain).addPhysics(physics).addBuildings(() => [...liveB.values()].map((l) => l.b))
    .addCapsules(function* () { for (const n of liveN) if (!n.rag && !n.npc.hidden && n.rig.group.visible) yield { position: [n.npc.x, n.npc.y, n.npc.z] as [number, number, number], height: 3.7, radius: 0.5, object: n }; });
  const decals = new Decals(engine.device, engine.scene, { max: 96 });
  engine.effects.styles.blood = { color: 0x6a0707, opacity: 0.9 };
  await loadStep('Forging the rifle', 0.93);
  // ?gun=hi: the high-poly rifle, with the engine's procedural steel (brushed grain) and rubber (moulded grain) giving the surfaces micro-detail; ?gunshow=1 puts one on display near the car to look at from any side
  const hiGun = q.get('gun') !== 'lo';          // the high-poly rifle; ?gun=lo for the old one
  const rifleModel = hiGun ? marksmanHigh({ aoRays: 10 }) : lowPolyMarksman();
  const rifleMats = hiGun
    ? { steel: proceduralMaterial(d, 'paint', { color: 0x8a8e95, tile: 14, roughness: 0.42, bump: 0.6, clearcoat: 0 }), poly: proceduralMaterial(d, 'rubber', { color: 0x8e9094, tile: 20, roughness: 0.62, bump: 1.1 }), rubber: proceduralMaterial(d, 'rubber', { color: 0x3a3a3c, tile: 16 }), dark: new Material({ color: 0x151617, roughness: 0.9 }) }
    : { steel: new Material({ color: 0x8a8e95, roughness: 0.4, metalness: 0.35 }), poly: new Material({ color: 0x6a6c70, roughness: 0.65 }), rubber: new Material({ color: 0x2a2a2b, roughness: 0.9 }), dark: new Material({ color: 0x151617, roughness: 0.9 }) };
  const rifle = meshesFromModel(rifleModel, { materials: rifleMats, fallback: 'poly' });
  if (q.get('gunshow')) {
    const show = meshesFromModel(rifleModel, { materials: rifleMats, fallback: 'poly' }), p0 = car.chassis.position;
    show.body.position = [p0[0] + 3, terrain.heightAt(p0[0] + 3, p0[2]) + 4.5, p0[2]];
    engine.scene.add(show.body);
    (window as unknown as { __gunShow: unknown }).__gunShow = show.body;
    (window as unknown as { __showArms: () => unknown }).__showArms = () => makeArms(show.body as Group);
  }
  const vm = new Viewmodel(engine.scene, rifle.body);
  vm.muzzle = [...MARKSMAN_MUZZLE]; vm.offset = [...MARKSMAN_VIEW.offset]; vm.aimOffset = [...MARKSMAN_VIEW.aimOffset]; vm.sprintOffset = [...MARKSMAN_VIEW.sprintOffset];
  await loadStep('Fitting the hands', 0.94);
  const preArms = await armModels;
  // THE HANDS ON THE RIFLE: `ViewmodelArms` puts two bare arms (`fpsArm`) in the viewmodel's group, so they follow the bob, sway and recoil of the weapon; ?arms=0 leaves them out, ?arms=bare gives bare arms (gloves and sleeves are the default)
  const armsOn = q.get('arms') !== '0', armsBare = q.get('arms') === 'bare';          // gloved and sleeved by default (bare hands read as waxy up close); ?arms=bare for the bare arms
  const gloveMat = proceduralMaterial(d, 'cloth', { color: 0xffffff, tile: 1.7, bump: 0.3, roughness: 0.95 }), sleeveMat = proceduralMaterial(d, 'cloth', { color: 0xffffff, tile: 1.1, bump: 0.35, roughness: 1 });
  const makeArms = (parent: Group, holds?: { right: ArmHold; left: ArmHold }) => new ViewmodelArms(parent, {
    bare: armsBare, models: preArms, materials: { skin: peopleMats.skin, nail: new Material({ color: 0xffffff, roughness: 0.25 }), sleeve: sleeveMat, glove: gloveMat, guard: new Material({ color: 0xffffff, roughness: 0.5 }), strap: gloveMat },
    ...(holds ?? {
      // the right hand on the pistol grip with the INDEX FINGER ON THE TRIGGER (laid out straight while the others grip), the left UNDER THE BARREL (palm up, fingers round the handguard)
      right: { wrist: [0.08, -0.11, -0.1], towardsElbow: [0.3, -0.55, -0.78], palm: [-0.75, 0, 0.65], pose: 'grip', extra: { index_0: [-0.5, 0, 0], index_1: [-0.85, 0, 0], index_2: [-0.45, 0, 0] }, idle: ['trigger', 'thumb', 'settle'] },
      left: { wrist: [-0.03, 0.04, 0.5], towardsElbow: [-0.3, -0.3, -0.9], palm: [0.1, 1, 0], pose: 'grip', amount: 0.62, idle: ['regrip', 'settle', 'thumb'] },
    }),
  });
  const arms = armsOn ? makeArms(vm.root) : null;
  if (arms) { vm.offset = [0.2, -0.43, 0.46]; vm.sprintOffset = [0.16, -0.58, 0.5]; }         // the weapon sits higher than without hands: the forearms come up from the bottom corners of the screen
  await loadStep('Making the second pair of hands', 0.945);
  // YOUR HANDS, ALWAYS: with no weapon out the same arms hang in a relaxed pose low in the view (a second Viewmodel without a weapon: it bobs and sways with you); G swaps them for the rifle
  const handsVm = new Viewmodel(engine.scene);
  handsVm.offset = [0, -0.37, 0.62]; handsVm.aimOffset = [0, -0.37, 0.62]; handsVm.sprintOffset = [0, -0.47, 0.6]; handsVm.bob = 0.02; handsVm.sprintTurn = 0;                  // no weapon to tilt: running only lowers the hands
  const freeArms = armsOn ? makeArms(handsVm.root, {
    right: { wrist: [0.33, -0.02, 0.02], towardsElbow: [0.5, -0.5, -0.72], roll: -0.4, pose: 'relaxed', amount: 0.5 },
    left: { wrist: [-0.33, -0.02, 0.02], towardsElbow: [-0.5, -0.5, -0.72], roll: 0.4, pose: 'relaxed', amount: 0.5 },
  }) : null;
  let swingPhase = 0;
  handsVm.visible = false;
  vm.visible = false;
  let gunOn = false, gunCool = 0, shots = 0;
  const killNpc = (n: LiveN, d: [number, number, number], at: [number, number, number]) => {
    if (talking === n) closeDialogue();
    const rag = new RigRagdoll(physics, n.rig.nodes, { velocity: [d[0] * 5, d[1] * 5 + 1.5, d[2] * 5], userData: n });
    rag.impulse([d[0] * 40, d[1] * 40 + 10, d[2] * 40], 'spine', at);
    n.rag = rag;
    decals.add('blood', [n.npc.x, terrain.heightAt(n.npc.x, n.npc.z), n.npc.z], terrain.normalAt(n.npc.x, n.npc.z), { size: 2.4, life: 90 });
    if (shots >= 0) engine.ui.toast?.(`${n.npc.persona.name} is down`);
  };
  // villagers notice the world: a gunshot makes everybody within 45 m stop and turn to the shooter (flinching, or cowering when it is close), and a car or a sprinting player close by turns heads
  const reactToNoise = (x: number, z: number, loud: number) => {
    for (const n of liveN) {
      if (n.rag || n.npc.hidden) continue;
      const d = Math.hypot(n.npc.x - x, n.npc.z - z);
      if (d > 45 * loud || n.npc.state === 'talk') continue;
      n.npc.alert(x, z, 3 + 2 * Math.random());
      n.anim?.trigger(d < 8 ? 'cower' : 'flinch', d < 8 ? 1 : 0.6 + 0.4 * (1 - d / 45));
    }
  };
  const shoot = () => {
    if (mode !== 'walk' || !gunOn || gunCool > 0 || talking) return;
    gunCool = 0.16; shots++; vm.fire();
    reactToNoise(fps.x, fps.z, 1);
    const r = fps.ray(), sp = vm.aiming ? 0.002 : 0.01;
    const d: [number, number, number] = [r.dir[0] + (engine.random() - 0.5) * sp, r.dir[1] + (engine.random() - 0.5) * sp, r.dir[2] + (engine.random() - 0.5) * sp];
    const dl = Math.hypot(d[0], d[1], d[2]); d[0] /= dl; d[1] /= dl; d[2] /= dl;
    engine.audio.gunshot(undefined, { close: true });                          // your own rifle: in your head, not at a place
    const mz = vm.muzzleWorld();                                                // the flash starts at the end of the barrel (it used to be placed on the camera ray: the middle of the screen)
    engine.effects.burst({ position: [mz.position[0] + mz.forward[0] * 0.3, mz.position[1] + mz.forward[1] * 0.3, mz.position[2] + mz.forward[2] * 0.3], style: 'flash', count: 2, speed: [0, 0.4], life: [0.04, 0.07], size: [0.5, 0.9], radius: 0.05 });
    const hit = worldQ.cast(r.origin, d, 500);
    if (!hit) return;
    if (hit.kind === 'character') {
      engine.effects.burst({ position: hit.point, style: 'blood', count: 14, speed: [2, 7], direction: [hit.normal[0], hit.normal[1] + 0.2, hit.normal[2]], spread: 0.6, life: [0.3, 0.7], size: [0.25, 0.08], gravity: 19.6, drag: 0.3 });
      killNpc(hit.object as LiveN, d, hit.point);
      return;
    }
    decals.add('bullet', hit.point, hit.normal);
    engine.effects.burst({ position: hit.point, style: hit.kind === 'terrain' ? 'dust' : 'spark', count: hit.kind === 'terrain' ? 6 : 8, direction: hit.normal, spread: 0.5, speed: [2, 8], life: [0.2, 0.6], size: hit.kind === 'terrain' ? [0.5, 1.2] : [0.25, 0.06], gravity: hit.kind === 'terrain' ? -0.5 : 19.6, drag: 0.4 });
    if (hit.kind === 'body') (hit.object as { applyImpulse(v: [number, number, number], at?: [number, number, number]): void }).applyImpulse([d[0] * 30, d[1] * 30, d[2] * 30], hit.point);
  };
  fps.clicks.push(shoot);
  canvas.addEventListener('mousedown', (e) => { if (e.button === 2 && gunOn) vm.aiming = true; });
  window.addEventListener('mouseup', (e) => { if (e.button === 2) vm.aiming = false; });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  { const p = car.chassis.position; engine.camera.target = [p[0], p[1] + 2.2, p[2]]; engine.camera.distance = low ? 0.5 : 24; engine.camera.yaw = dir0 + Math.PI + 0.7; engine.camera.pitch = low ? 0.02 : 0.2; }

  await loadStep('Making the trunks solid', 0.95);
  // TREES ARE SOLID: static capsule bodies for the trunks within 50 cells of the car (made and dropped as it moves), circles for the walker
  const trunkRadius = (species: string, scale: number) => Math.max(0.5, TREE_SPECIES[species].trunkRadius * generateTreeHeight(species) * scale * 0.8);
  const trunkBodies = new Map<string, ReturnType<typeof physics.addBody>>();
  let trunkClock = 0, frameN = 0;
  // ?perf=1: time the parts of the frame (worst and average ms in `__example.perf`)
  let prepSkip = 0;
  const perfOn = !!q.get('perf');
  const perf: Record<string, { n: number; sum: number; max: number }> = {};
  const tm = q.get('perf') ? (name: string, f: () => void) => { const s = performance.now(); f(); const d = performance.now() - s, p = (perf[name] ??= { n: 0, sum: 0, max: 0 }); p.n++; p.sum += d; p.max = Math.max(p.max, d); } : (_n: string, f: () => void) => f();
  const updateTrunks = (fx: number, fz: number) => {
    const want = new Set<string>();
    let made = 0;                                                        // at most 5 new colliders per call (every 0.2 s): driving fast into a forest made 50 ms hitches
    circles.length = 0;
    for (const s of stands) {
      for (const p of s.field.near(fx, fz, 50)) {
        const r = trunkRadius(s.species, p.scale), key = s.species + p.id;
        want.add(key);
        if (Math.hypot(p.x - fx, p.z - fz) < 12) circles.push({ x: p.x, z: p.z, r });
        if (!trunkBodies.has(key) && made++ < 5) { const hh = Math.max(2, generateTreeHeight(s.species) * p.scale * 0.22); trunkBodies.set(key, physics.addBody({ shape: { type: 'capsule', radius: r, halfHeight: hh }, mass: 0, position: [p.x, p.y + hh + r * 0.5, p.z], friction: 0.7 })); }
      }
    }
    for (const p of boulders.near(fx, fz, 50)) {
      const r = 0.85 * p.scale * BOULDER_R, key = 'r' + p.id;
      want.add(key);
      if (Math.hypot(p.x - fx, p.z - fz) < 14 + r) circles.push({ x: p.x, z: p.z, r });
      if (!trunkBodies.has(key) && made++ < 5) trunkBodies.set(key, physics.addBody({ shape: { type: 'sphere', radius: r }, mass: 0, position: [p.x, p.y + r * 0.35, p.z], friction: 0.8 }));
    }
    for (const p of outcrops.near(fx, fz, 50)) {
      const r = 0.8 * p.scale * BOULDER_R, key = 'o' + p.id;
      want.add(key);
      if (Math.hypot(p.x - fx, p.z - fz) < 14 + r) circles.push({ x: p.x, z: p.z, r });
      if (!trunkBodies.has(key) && made++ < 5) trunkBodies.set(key, physics.addBody({ shape: { type: 'capsule', radius: r, halfHeight: Math.max(0.1, r * 0.9) }, mass: 0, position: [p.x, p.y + r * 1.3, p.z], friction: 0.8 }));
    }
    for (const [k, b] of trunkBodies) if (!want.has(k)) { physics.removeBody(b); trunkBodies.delete(k); }
  };

  // CHOPPING: the tree falls as a rigid body (the real trunk and crown meshes on a capsule); a few seconds later it becomes LOGS: the crown goes, the trunk is cut into
  // pieces that stay as bodies you can drive into and push (at most 60 logs: the oldest disappear)
  type Falling = { species: string; body: ReturnType<typeof physics.addBody>; meshes: Mesh[]; born: number; H: number; r: number; scale: number };
  const falling: Falling[] = [];
  const stumps: { mesh: Mesh; body: ReturnType<typeof physics.addBody> }[] = [];
  const logs: { body: ReturnType<typeof physics.addBody>; mesh: Mesh }[] = [];
  const chop = (x: number, z: number) => {
    for (const s of stands) {
      const hit = s.field.remove(x, z, 6);
      for (const h of hit) {
        const v = s.variants[Math.min(s.variants.length - 1, h.variant)], parts = v.lods[0];
        const trunk = new Mesh(parts[0].geometry, parts[0].material), crown = new Mesh(parts[1].geometry, parts[1].material);
        const sc = h.scale, H = generateTreeHeight(s.species) * sc, r = trunkRadius(s.species, sc);
        trunk.scale = [sc, sc, sc]; crown.scale = [sc, sc, sc]; trunk.castShadow = crown.castShadow = true;
        engine.scene.add(trunk, crown);
        const body = physics.addBody({ shape: { type: 'capsule', radius: r, halfHeight: Math.max(0.1, H * 0.35 - r) }, mass: 30 * sc, position: [h.x, h.y + H * 0.38, h.z], angularVelocity: [Math.sin(h.yaw) * 0.6, 0, Math.cos(h.yaw) * 0.6], friction: 0.8, mesh: trunk, meshOffset: [0, H * 0.38, 0] });
        falling.push({ species: s.species, body, meshes: [trunk, crown], born: performance.now(), H, r, scale: sc });
        engine.effects.dust?.([h.x, h.y + 1, h.z], 3);
        // what is left standing: a stump with a pale cut top, solid
        const stump = new Mesh(cylinderGeometry(r * 0.95, r * 1.15, 2.4, 10), barks[s.species]);
        stump.position = [h.x, h.y + 0.9, h.z]; engine.scene.add(stump);
        const sb = physics.addBody({ shape: { type: 'capsule', radius: r * 1.05, halfHeight: 0.6 }, mass: 0, position: [h.x, h.y + 0.9, h.z], friction: 0.8 });
        stumps.push({ mesh: stump, body: sb });
        while (stumps.length > 80) { const o = stumps.shift()!; physics.removeBody(o.body); engine.scene.remove(o.mesh); }
      }
    }
  };
  const cutLogs = (f: Falling) => {
    const q = f.body.quaternion, p = f.body.position, axis: [number, number, number] = [2 * (q[0] * q[1] + q[3] * q[2]), 1 - 2 * (q[0] * q[0] + q[2] * q[2]), 2 * (q[1] * q[2] - q[3] * q[0])];
    const base: [number, number, number] = [p[0] - axis[0] * f.H * 0.38, p[1] - axis[1] * f.H * 0.38, p[2] - axis[2] * f.H * 0.38];
    const len = Math.max(4.4, TREE_SPECIES[f.species].trunkLength * f.H), n = Math.max(1, Math.min(4, Math.floor(len / 4.4)));
    for (let k = 0; k < n; k++) {
      const rk = f.r * (1 - 0.45 * (k + 0.5) / n), c = 2.4 + k * 4.4;
      const mesh = new Mesh(cylinderGeometry(rk * 0.92, rk, 4.2, 10), barks[f.species]);
      engine.scene.add(mesh);
      const body = physics.addBody({ shape: { type: 'capsule', radius: rk, halfHeight: Math.max(0.1, 2.1 - rk) }, mass: 6 * rk * rk, position: [base[0] + axis[0] * c, base[1] + axis[1] * c, base[2] + axis[2] * c], quaternion: [q[0], q[1], q[2], q[3]], velocity: [...f.body.velocity] as [number, number, number], friction: 0.8, mesh });
      logs.push({ body, mesh });
    }
    while (logs.length > 60) { const o = logs.shift()!; physics.removeBody(o.body); engine.scene.remove(o.mesh); }
    physics.removeBody(f.body);
    for (const m of f.meshes) engine.scene.remove(m);
    engine.effects.dust?.([p[0], p[1] + 1, p[2]], 4);
  };
  const treeHeights: Record<string, number> = {};
  const generateTreeHeight = (species: string) => (treeHeights[species] ??= generateTree(species, 11).height);

  const useTool = (p: [number, number, number] | null) => {
    if (!p) return;
    const t = TOOLS[tool], [x, , z] = p;
    if (t === 'raise') { terrain.raise(x, z, 9, 5); terrain.refresh(); }
    else if (t === 'dig') { terrain.raise(x, z, 9, -5); terrain.refresh(); }
    else if (t === 'flatten') { terrain.flatten(x, z, 12, p[1], 0.9); terrain.refresh(); }
    else if (t === 'road') {
      waypoints.push([x, z]);
      const m = new Mesh(new Geometry({ positions: [-0.4, 0, -0.4, 0.4, 0, -0.4, 0, 3, 0, 0.4, 0, 0.4, -0.4, 0, 0.4], indices: [0, 1, 2, 1, 3, 2, 3, 4, 2, 4, 0, 2] }), new Material({ color: 0xffd66b, emissive: 0xffd66b, emissiveIntensity: 0.6 }));
      m.position = [x, terrain.heightAt(x, z), z]; engine.scene.add(m); marks.push(m);
      refreshHud();
    } else if (t === 'route') {
      // the cheapest way (round hills, along valleys) from the car, or from the first click, to here
      const from: [number, number] = routeFrom ?? [car.chassis.position[0], car.chassis.position[2]];
      const way = planRoute(terrain, from, [x, z], { step: 10, extra: woods, bounds: win(70), seed: 7 });
      if (way) buildRoad(way); else hint.set('no route there (too steep)');
      routeFrom = null;
    } else if (t === 'river') { if (!addRiver(x, z)) hint.set('the water has nowhere to run from here'); }
    else if (t === 'chop') chop(x, z);
  };
  const finishRoad = () => {
    if (waypoints.length >= 2) buildRoad(waypoints.map((w) => [w[0], w[1]] as [number, number]));
    waypoints.length = 0;
    for (const m of marks) { engine.scene.remove?.(m); m.visible = false; }
    marks.length = 0;
    refreshHud();
  };
  // (the terrain tools - raise, dig, flatten, road, route, river, chop - are still here for the tests and as examples of the API, but the demo does not offer them: it is a driving and walking showcase now)
  canvas.addEventListener('dblclick', () => { if (TOOLS[tool] === 'road') finishRoad(); });

  await loadStep('Building the drone', 0.955);
  // THE DRONE: a first-person stunt drone. F launches it from where you stand (the floor under your feet), F again lands you where it came down (or on the ground directly below it).
  // Mouse looks (up, down, left, right), W A S D fly forward, back and sideways along the view's heading, left mouse climbs, right mouse descends, Shift is a boost. It banks into sideways
  // movement and tips its nose into forward speed like a real FPV quad, and it cannot pass through the ground, the trees or the walls.
  type V3 = [number, number, number];
  const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot3 = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const rotAbout = (v: V3, ax: V3, th: number): V3 => { const c = Math.cos(th), sn = Math.sin(th), k = dot3(ax, v) * (1 - c), w = cross3(ax, v); return [v[0] * c + w[0] * sn + ax[0] * k, v[1] * c + w[1] * sn + ax[1] * k, v[2] * c + w[2] * sn + ax[2] * k]; };
  const unit3 = (v: V3): V3 => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
  // the drone is a body with a forward and an up axis (no yaw / pitch angles: it can face any way, upside down too)
  const drone = {
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, tilt: 0, mx: 0, my: 0, f: [0, 0, 1] as V3, u: [0, 1, 0] as V3,
    /** Set while it is crashing: a tumble (`phase` 'tumble'), then the picture breaking up (`'static'`), then you are back on your feet. */
    gear: 1, fov: 1.75,
    crash: null as null | { t: number; phase: 'tumble' | 'static'; w: V3; ts: number },
    /** Face a heading and pitch (radians) with the horizon level. */
    set(yaw: number, pitch: number) { this.f = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)]; this.u = [-Math.sin(yaw) * Math.sin(pitch), Math.cos(pitch), -Math.cos(yaw) * Math.sin(pitch)]; },
    get yaw() { return Math.atan2(this.f[0], this.f[2]); },
    get pitch() { return Math.asin(Math.max(-1, Math.min(1, this.f[1]))); },
  };
  const droneKeys = new Set<string>(); let droneUp = false, droneDown = false, droneBoost = false;
  window.addEventListener('keydown', (e) => droneKeys.add(e.key.toLowerCase()));
  window.addEventListener('keyup', (e) => droneKeys.delete(e.key.toLowerCase()));
  window.addEventListener('blur', () => { droneKeys.clear(); droneUp = droneDown = false; });
  canvas.addEventListener('mousedown', (e) => { if (mode !== 'drone' || isTouch) return; if (e.button === 0) droneUp = true; else if (e.button === 2) droneDown = true; });
  window.addEventListener('mouseup', (e) => { if (e.button === 0) droneUp = false; else if (e.button === 2) droneDown = false; });
  // MOUSE: up and down pitch the whole drone without limit (dives, loops, flips); left and right ROLL it (a barrel roll when you keep going), and a banked drone turns that way
  let droneSettle = 0;
  document.addEventListener('pointerlockchange', () => { droneSettle = 3; });
  window.addEventListener('mousemove', (e) => {
    if (mode !== 'drone' || document.pointerLockElement !== canvas) return;
    if (droneSettle > 0) { droneSettle--; return; }
    if (Math.abs(e.movementX) > 400 || Math.abs(e.movementY) > 400) return;
    drone.mx += e.movementX; drone.my += e.movementY;
  });
  // the drone's HEADLAMP: a spot light on its nose, on at dusk and at night (L toggles it with the other lights)
  const droneLamp = new SpotLight([0, 0, 0], [0, 0, 1], 0.7, 0.55, 0xe8f0ff, 1100, 150); droneLamp.visible = false; engine.scene.add(droneLamp);
  const fpsWalkDefaults = { crouchWalk: fps.crouchWalk, jumpSpeed: fps.jumpSpeed };
  // THREE GEARS (Q down, E up): top speed and climb rate in cells per second, and how quickly it answers (a faster gear has more inertia); Shift boosts x1.6 in every gear
  const GEARS = [{ max: 34, climb: 16, acc: 3.4 }, { max: 72, climb: 28, acc: 2.8 }, { max: 130, climb: 44, acc: 2.3 }];
  /** Push a point out of what the drone can hit at its real height: tree trunks (about 18 cells tall), walls and fences only up to their tops, a house up to its roof. */
  const droneCollide = (x: number, y: number, z: number, gy: number): [number, number] => {
    const h = y - gy;
    const hit = (px: number, pz: number, m: number) => { const dx = x - px, dz = z - pz, d = Math.hypot(dx, dz); if (d < m && d > 1e-6) { x = px + (dx / d) * m; z = pz + (dz / d) * m; } };
    for (const s of stands) for (const p of s.field.near(x, z, 12)) if (h < generateTreeHeight(s.species) * p.scale * 0.6) hit(p.x, p.z, trunkRadius(s.species, p.scale) + 0.6);       // every standing trunk round it, asked of the plant fields (the walker's circles are only kept near the walker), up to 60% of the tree's height
    for (const f of [boulders, outcrops]) for (const p of f.near(x, z, 8)) { const rr = 0.85 * p.scale * BOULDER_R; if (h < rr * 2.4 + 1) hit(p.x, p.z, rr + 0.5); }
    for (const l of liveB.values()) if (l.b.near(x, z, 3) && y < l.b.y + l.b.plan.h + l.b.plan.rise + 0.5) [x, z] = l.b.collide(x, z, 0.6, y - 2.1);
    for (const l of liveR.values()) if (l.r.near(x, z, 3)) [x, z] = l.r.collide(x, z, 0.6, y - 2.1);
    if (h < 8.5) [x, z] = collideProps(x, z, 0.6, h);
    return [x, z];
  };
  // THE CRASH: a hard hit (a fast impact on a tree, a wall or the ground) kills the motors: the drone tumbles, bounces and spins, the picture breaks up into static (a canvas of white noise and
  // a NO SIGNAL), then you are back on your feet where it came down. Gentle contact only bumps and skids (the guard rails).
  const CRASH_WALL = 13, CRASH_GROUND = 21;
  const staticCanvas = document.createElement('canvas'); staticCanvas.width = 160; staticCanvas.height = 90;
  staticCanvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;image-rendering:pixelated;pointer-events:none;z-index:4;opacity:0;display:none';
  const staticLabel = document.createElement('div'); staticLabel.textContent = 'NO SIGNAL';
  staticLabel.style.cssText = 'position:fixed;left:50%;top:46%;transform:translateX(-50%);color:#fff;font:700 38px monospace;letter-spacing:0.25em;text-shadow:0 0 12px #000;pointer-events:none;z-index:6;display:none';
  document.body.append(staticCanvas, staticLabel);
  const sctx = staticCanvas.getContext('2d')!, simg = sctx.createImageData(160, 90);
  const showStatic = (level: number, label = false) => {
    staticCanvas.style.display = level > 0.01 ? 'block' : 'none'; staticCanvas.style.opacity = String(Math.min(1, level)); staticLabel.style.display = label && level > 0.5 ? 'block' : 'none';
    if (level > 0.01) {
      const d = simg.data; let shift = 0;
      for (let y = 0; y < 90; y++) { if (Math.random() < 0.06) shift = Math.floor(Math.random() * 60) - 30; else if (Math.random() < 0.3) shift = 0; const bar = Math.random() < 0.04 ? 90 : 0; for (let x = 0; x < 160; x++) { const v = Math.min(255, (Math.random() * 255 + bar) | 0), i = (y * 160 + ((x + shift + 160) % 160)) * 4; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; } }
      sctx.putImageData(simg, 0, 0);
    }
    engine.audio.setStatic(level > 0.01 ? level : 0);
  };
  const droneCamera = (f: V3, u: V3, shake = 0): void => {
    const r = cross3(f, u), fv = rotAbout(f, r, -drone.tilt), uv = rotAbout(u, r, -drone.tilt), eye: V3 = [drone.x + (Math.random() - 0.5) * shake, drone.y + (Math.random() - 0.5) * shake, drone.z + (Math.random() - 0.5) * shake];
    engine.camera.override = { eye, target: [eye[0] + fv[0] * 10, eye[1] + fv[1] * 10, eye[2] + fv[2] * 10], up: uv, fov: drone.fov, near: 0.12 };
    engine.camera.target = [drone.x, drone.y, drone.z];
    droneLamp.visible = !drone.crash || drone.crash.phase === 'tumble' ? lampsOn() : false;
    droneLamp.position = [drone.x + fv[0] * 0.8, drone.y + fv[1] * 0.8 - 0.2, drone.z + fv[2] * 0.8]; droneLamp.direction = fv;
  };
  const startCrash = (nx: number, ny: number, nz: number) => {
    if (drone.crash) return;
    const v: V3 = [drone.vx, drone.vy, drone.vz], vn = dot3(v, [nx, ny, nz]);
    // bounce off whatever it hit (kept soft: it is a toy), and spin about a random axis
    drone.vx = (v[0] - 1.7 * vn * nx) * 0.5 + (Math.random() - 0.5) * 6; drone.vy = (v[1] - 1.7 * vn * ny) * 0.5 + 3 + Math.random() * 4; drone.vz = (v[2] - 1.7 * vn * nz) * 0.5 + (Math.random() - 0.5) * 6;
    const ax = unit3([Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5]), om = 7 + Math.random() * 6;
    drone.crash = { t: 0, phase: 'tumble', w: [ax[0] * om, ax[1] * om, ax[2] * om], ts: 0 };
    droneUp = droneDown = false; drone.mx = drone.my = 0;
    engine.audio.setDrone(null);
    engine.ui.toast?.('Drone crashed');
  };
  const updateCrash = (dt: number) => {
    const c = drone.crash!;
    c.t += dt;
    if (c.phase === 'tumble') {
      drone.vy -= 38 * dt; const air = Math.exp(-0.5 * dt); drone.vx *= air; drone.vz *= air;                // dead motors: it falls
      drone.x += drone.vx * dt; drone.y += drone.vy * dt; drone.z += drone.vz * dt;
      const gy = terrain.heightAt(drone.x, drone.z) + 0.45, [cx, cz] = droneCollide(drone.x, drone.y, drone.z, gy);
      if (Math.hypot(cx - drone.x, cz - drone.z) > 0.003) { const nx = cx - drone.x, nz = cz - drone.z, nl = Math.hypot(nx, nz) || 1, vn = (drone.vx * nx + drone.vz * nz) / nl; if (vn < 0) { drone.vx -= 1.5 * vn * nx / nl; drone.vz -= 1.5 * vn * nz / nl; } drone.x = cx; drone.z = cz; c.w = [c.w[0] + (Math.random() - 0.5) * 6, c.w[1] + (Math.random() - 0.5) * 6, c.w[2] + (Math.random() - 0.5) * 6]; c.ts = 0.14; }
      if (drone.y <= gy) {
        drone.y = gy;
        if (drone.vy < -3) { drone.vy = -drone.vy * 0.38; c.w = [c.w[0] * 0.7 + (Math.random() - 0.5) * 5, c.w[1] * 0.7, c.w[2] * 0.7 + (Math.random() - 0.5) * 5]; c.ts = 0.1; } else drone.vy = 0;
        const g = Math.exp(-3.5 * dt); drone.vx *= g; drone.vz *= g; c.w = [c.w[0] * (1 - 2 * dt), c.w[1] * (1 - 2 * dt), c.w[2] * (1 - 2 * dt)];
      }
      c.w = [c.w[0] * Math.exp(-0.5 * dt), c.w[1] * Math.exp(-0.5 * dt), c.w[2] * Math.exp(-0.5 * dt)];
      const wl = Math.hypot(...c.w);
      if (wl > 1e-4) { const ax = unit3(c.w); drone.f = unit3(rotAbout(drone.f, ax, wl * dt)); drone.u = rotAbout(drone.u, ax, wl * dt); drone.u = unit3([drone.u[0] - drone.f[0] * dot3(drone.f, drone.u), drone.u[1] - drone.f[1] * dot3(drone.f, drone.u), drone.u[2] - drone.f[2] * dot3(drone.f, drone.u)]); }
      c.ts = Math.max(0, c.ts - dt);
      droneCamera(drone.f, drone.u, c.ts > 0 ? 0.5 : 0.08);
      showStatic(Math.min(0.9, 0.04 + 0.42 * Math.max(0, c.t - 1.5) + (c.ts > 0 ? 0.22 : 0) + Math.random() * 0.06));       // a flicker you can see the tumble through, each bounce flashes it, the picture breaks up only in the last second or so
      speedo.set('');
      const slow = Math.hypot(drone.vx, drone.vy, drone.vz) < 2.5 && drone.y <= gy + 0.01;
      if (c.t > 3 || (c.t > 2.3 && slow)) { c.phase = 'static'; c.t = 0; }                              // at least two seconds of tumble to watch
    } else {
      showStatic(c.t < 1.3 ? 1 : Math.max(0, 1 - (c.t - 1.3) / 0.35), c.t < 1.35);                       // a second and a bit of white noise, then it clears onto the walker's view
      droneCamera(drone.f, drone.u, 0);
      if (c.t > 1.3 && mode === 'drone') {
        const gy = terrain.heightAt(drone.x, drone.z), [lx, lz] = collide(drone.x, drone.z);
        fps.x = lx; fps.z = lz; fps.yaw = drone.yaw; fps.pitch = 0; drone.crash = null; setMode('walk');
        fadeOut = 0.35; void gy;
      }
    }
  };
  let fadeOut = 0;
  const updateDrone = (dt: number) => {
    dt = Math.min(dt, 0.05);
    const G = GEARS[drone.gear - 1];
    fps.walk = fps.run = fps.crouchWalk = 0; fps.jumpSpeed = 0;                                       // the body stays where it launched the drone: the controller is only here for the mouse capture
    if (drone.crash) { updateCrash(dt); return; }
    let f = drone.f, u = drone.u, r = cross3(f, u);
    // the mouse: pitch about the right axis (nose up is positive: the mouse moving up), roll about the forward axis (the mouse moving right rolls right)
    const ld = engine.input.lookDelta(dt); drone.mx += ld.x / 0.0055; drone.my += ld.y / 0.0055;                           // the touch look pad and a gamepad's right stick, as mouse pixels
    const dx = drone.mx, dy = drone.my; drone.mx = drone.my = 0;
    if (dy) { const th = -dy * 0.0022; f = rotAbout(f, r, th); u = rotAbout(u, r, th); }
    if (dx) { u = rotAbout(u, f, dx * 0.0042); }
    r = cross3(f, u);
    // a banked drone turns towards its low side (its lift pulls that way): the heading turns about the world's vertical, in proportion to how far the up axis leans sideways
    const hl = Math.hypot(f[0], f[2]);
    if (hl > 0.25) {
      const rightH: V3 = [-f[2] / hl, 0, f[0] / hl], lean = dot3(u, rightH);
      const yawStep = -1.5 * lean * Math.min(1, (hl - 0.25) / 0.4) * dt;
      f = rotAbout(f, [0, 1, 0], yawStep); u = rotAbout(u, [0, 1, 0], yawStep);
      // it levels itself slowly when upright and no stick is held (an inverted or steeply banked drone stays as it is)
      if (!dx && u[1] > 0.3) { const al = -lean * 0.9 * dt; u = rotAbout(u, f, al); }
    }
    f = unit3(f); u = unit3([u[0] - f[0] * dot3(f, u), u[1] - f[1] * dot3(f, u), u[2] - f[2] * dot3(f, u)]); r = cross3(f, u);
    drone.f = f; drone.u = u;
    // thrust along the view: forward / back / sideways in 3D (nose down plus W is a dive); the mouse buttons climb and descend along the world's vertical
    const fw = Math.max(-1, Math.min(1, engine.input.axis('move.y'))), sd = Math.max(-1, Math.min(1, engine.input.axis('move.x')));       // W A S D, the arrows, a gamepad stick or the touch stick
    let wx = f[0] * fw + r[0] * sd, wy = f[1] * fw + r[1] * sd, wz = f[2] * fw + r[2] * sd; const wl = Math.hypot(wx, wy, wz); if (wl > 1) { wx /= wl; wy /= wl; wz /= wl; }
    const boost = droneKeys.has('shift') || droneBoost ? 1.6 : 1, kh = 1 - Math.exp(-G.acc * dt), climbIn = (droneUp ? 1 : 0) - (droneDown ? 1 : 0);
    drone.vx += (wx * G.max * boost - drone.vx) * kh; drone.vz += (wz * G.max * boost - drone.vz) * kh;
    drone.vy += (wy * G.max * boost + climbIn * G.climb * boost - drone.vy) * kh;
    drone.x += drone.vx * dt; drone.y += drone.vy * dt; drone.z += drone.vz * dt;
    const gy = terrain.heightAt(drone.x, drone.z) + 0.45;
    const [cx, cz] = droneCollide(drone.x, drone.y, drone.z, gy);
    if (Math.hypot(cx - drone.x, cz - drone.z) > 0.003) {                                              // (a building's local/world round trip alone moves a point by 1e-6: that is not a hit)
      const nx = cx - drone.x, nz = cz - drone.z, nl = Math.hypot(nx, nz) || 1, into = -(drone.vx * nx + drone.vz * nz) / nl;       // how fast it ran into what pushed it back
      drone.x = cx; drone.z = cz;
      if (into > CRASH_WALL) { startCrash(nx / nl, 0, nz / nl); return; }
      drone.vx *= 0.3; drone.vz *= 0.3;
    }
    if (drone.y <= gy) {
      if (drone.vy < -CRASH_GROUND || (Math.hypot(drone.vx, drone.vz) > 26 && drone.vy < -5)) { drone.y = gy; startCrash(0, 1, 0); return; }          // hit the ground hard
      drone.y = gy; if (drone.vy < 0) drone.vy = 0; const g = Math.exp(-7 * dt); drone.vx *= g; drone.vz *= g; }      // on the ground it skids to a stop
    const fwdV = drone.vx * f[0] + drone.vy * f[1] + drone.vz * f[2];
    drone.tilt += (0.3 * fwdV / G.max - drone.tilt) * (1 - Math.exp(-6 * dt));                      // the nose dips as it speeds up (camera only)
    droneCamera(f, u);                                                                                  // (the world streams round the drone: `engine.camera.target`)
    const spd = Math.hypot(drone.vx, drone.vy, drone.vz);
    drone.fov = 1.75 + 0.3 * Math.min(1, spd / (GEARS[2].max * 1.3));                                   // the view widens with speed
    speedo.set('G' + drone.gear + '   ' + Math.round((drone.y - gy + 0.45) * 0.5) + ' m   ' + Math.round(spd * 0.5 * 3.6) + ' km/h');
    const sp01 = Math.min(1, spd / (GEARS[2].max * 1.3));                                              // the SPEED across all gears (not just this gear's top): a dive, with gravity-free thrust behind it, screams
    engine.audio.setDrone(Math.min(1, 0.2 + 0.15 * Math.min(1, wl + Math.abs(climbIn)) + 0.65 * Math.pow(sp01, 0.8)), sp01);
  };
  const setMode = (m: Mode) => {
    if (m === mode) return;
    const was = mode;
    if ((was === 'walk' && m !== 'drone') || (was === 'drone' && m !== 'walk')) fps.disable();
    mode = m;
    if (m === 'walk') {
      fps.crouchWalk = fpsWalkDefaults.crouchWalk; fps.jumpSpeed = fpsWalkDefaults.jumpSpeed;        // (the drone had zeroed them)
      fps.enable(); if (!document.pointerLockElement) { try { void Promise.resolve(canvas.requestPointerLock()).catch(() => undefined); } catch { /* not allowed in this document */ } }
      if (was === 'drone') { speedo.set(''); droneLamp.visible = false; engine.camera.override = null; engine.audio.setDrone(null); if (!drone.crash) showStatic(0); }
    }
    if (m === 'drone') {
      drone.x = fps.x; drone.z = fps.z; drone.y = fps.feetY + 0.45; drone.vx = drone.vy = drone.vz = 0; drone.tilt = 0; drone.mx = drone.my = 0; drone.crash = null; showStatic(0); drone.set(fps.yaw, fps.pitch); droneUp = droneDown = false;
      if (!fps.enabled) fps.enable();
    }
    refreshHud();
  };
  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (talking) { const n = Number(e.key); if (n >= 1 && n <= TOPICS.length) pickTopic(n - 1); else if (k === 'escape') closeDialogue(); e.preventDefault(); return; }
    if ('1234'.includes(e.key) && e.key) clock.time = [8, 12.5, 17.7, 23.5][Number(e.key) - 1];                 // morning, noon, sunset, night
    if (e.key === '[') clock.targetWeather = Math.max(0, clock.targetWeather - 0.34);
    if (e.key === ']') clock.targetWeather = Math.min(1, clock.targetWeather + 0.34);
    if (e.key === '\\') clock.dayLength = clock.dayLength > 0 ? 0 : 480;
    if (mode === 'drone' && (k === 'q' || k === 'e') && !drone.crash) { drone.gear = Math.max(1, Math.min(3, drone.gear + (k === 'e' ? 1 : -1))); engine.ui.toast?.('Drone gear ' + drone.gear); }
    if (k === 'c' && mode === 'drive') { camView = (camView + 1) % 3; engine.ui.toast?.(['Camera: chase', 'Camera: low chase', 'Camera: bonnet'][camView]); }
    if (k === 'g' && mode === 'walk') { gunOn = !gunOn; if (!gunOn) vm.aiming = false; engine.ui.toast?.(gunOn ? 'Rifle: click fires, right mouse aims, Q / E lean while aiming' : 'Rifle away'); }
    if (k === 'l') { lampsManual = lampsManual === null ? true : lampsManual ? false : null; engine.ui.toast?.(lampsManual === null ? 'Lights: auto' : lampsManual ? 'Lights: on' : 'Lights: off'); }
    if (k === 'f' && !toolCam) {
      if (mode === 'walk') { if (!talking) { gunOn = false; vm.aiming = false; setMode('drone'); engine.ui.toast?.('Drone: left click up, right click down, F lands'); } }
      else if (mode === 'drone') { const [lx, lz] = collide(drone.x, drone.z); fps.x = lx; fps.z = lz; fps.yaw = drone.yaw; fps.pitch = 0; setMode('walk'); }
    } else if (k === 'f') {
      if (mode === 'walk') setMode('orbit');
      else { fps.x = mode === 'drive' ? car.chassis.position[0] + 3 : engine.camera.target[0]; fps.z = mode === 'drive' ? car.chassis.position[2] : engine.camera.target[2]; fps.yaw = engine.camera.yaw + Math.PI; fps.pitch = 0; setMode('walk'); }
    }
    if (k === 'e' && mode !== 'drone' && !(mode === 'walk' && fps.canLean)) {                                          // while aiming E leans instead of using things
      if (mode === 'walk' && (() => { const n = nearestNpc(fps.x, fps.z, 8); if (!n) return false; let dd = 99; for (const l of liveB.values()) { if (!l.b.near(fps.x, fps.z, 10)) continue; const q = l.b.nearestDoor(fps.x, fps.z, 8); if (q && q.distance < dd) dd = q.distance; } if (Math.hypot(n.npc.x - fps.x, n.npc.z - fps.z) > dd) return false; openDialogue(n); return true; })()) { /* a villager to talk to */ }
      else if (mode === 'walk' && collectKey()) { /* a key was in reach */ }
      else if (mode === 'walk' && useDoor(fps.x, fps.z)) { /* a door was in reach */ }
      else if (mode === 'drive') {
        const p = car.chassis.position;
        fps.x = p[0] + 3.2; fps.z = p[2]; fps.yaw = engine.camera.yaw + Math.PI; fps.pitch = 0; setMode('walk');
      } else {
        const px = mode === 'walk' ? fps.x : engine.camera.target[0], pz = mode === 'walk' ? fps.z : engine.camera.target[2];
        if (Math.hypot(px - car.chassis.position[0], pz - car.chassis.position[2]) < 16 || mode === 'orbit') setMode('drive');
      }
    }
    if (k === 'r' && mode !== 'walk' && mode !== 'drone') { damage.dispose(); car.dispose(engine.scene); const cq = car.chassis.quaternion, p = car.chassis.position; car = makeCar(p[0], p[2], Math.atan2(2 * (cq[0] * cq[2] + cq[3] * cq[1]), 1 - 2 * (cq[0] * cq[0] + cq[1] * cq[1]))); damage = new CarDamage(physics, engine.scene, car, visual); (window as any).__example.car = car; (window as any).__example.damage = damage; }
    if (e.key === ' ' || e.key.startsWith('Arrow')) e.preventDefault();
  });
  document.addEventListener('pointerlockchange', () => { if (!document.pointerLockElement && mode === 'walk') { if (talking) closeDialogue(); else if (toolCam) setMode('orbit'); } refreshHud(); });
  /** Put a fresh car at (x, z) facing `heading` (0 = +Z) and make it the one you drive. */
  const placeCar = (x: number, z: number, heading: number) => { damage.dispose(); car.dispose(engine.scene); car = makeCar(x, z, heading); damage = new CarDamage(physics, engine.scene, car, visual); (window as any).__example.car = car; };
  const input = engine.input;
  input.bind('brake', ' ', 'pad:x', 'touch:b');
  terrain.onChange(() => fields.forEach((f) => f.refresh()));
  syncWater();

  const base = Number(q.get('quality') ?? 1);
  if (q.get('budget') !== '0') engine.budget.enable({ targetFps: 60 });
  const speedo = ui.text('', { anchor: 'bottom', y: 44, size: 26, bold: true });
  let lastWalk: [number, number] = [0, 0];
  const speedBar = ui.bar({ anchor: 'bottom', y: 30, width: 190, height: 10, color: '#ffd66b', value: 0 });
  // ---- the car's engine: a gearbox (the revs rise and fall through five gears and shifts), exhaust smoke that follows the revs and the throttle, and MUD: the river and lake banks are soft (grip falls to 40%),
  // a wheel that spins there throws mud, and every wheel digs a rut and paints it dark (the terrain is edited a little, without rebuilding the plants)
  let lampsManual: boolean | null = null;                       // L: auto (dusk, night, storms) -> on -> off
  const lampsOn = () => lampsManual ?? (clock.time < 6.5 || clock.time > 18.3 || clock.weather > 0.55);
  let camView = 0, camOwned = false;
  const gearbox = new Gearbox();
  engine.effects.styles.exhaust = { color: 0xa4a7ac, opacity: 0.3, fadeIn: 0.2, fadeOut: 0.75 };
  engine.effects.styles.mudSpray = { color: 0x4a382a, opacity: 0.85, fadeIn: 0.04, fadeOut: 0.5 };
  const GRIP = 1.8, wheelRut = [0, 0, 0, 0].map(() => ({ x: 1e9, z: 1e9 }));
  await loadStep('Mud on the wheels', 0.96);
  // MUD ON THE WHEELS: a coat that builds while the tyres turn in mud (and when they throw it), dries off very slowly and washes off in water; it tints the tyre and the rim and makes them rough (a material colour multiplies the vertex colours)
  let mudCoat = 0;
  const MUD_TINT: [number, number, number] = [0xa4, 0x80, 0x5a];
  const applyCoat = () => {
    const k = Math.min(1, mudCoat), mix = (m: number) => Math.round(255 + (m - 255) * k);
    const c = (mix(MUD_TINT[0]) << 16) | (mix(MUD_TINT[1]) << 8) | mix(MUD_TINT[2]);
    kinds.tyre.color = c; kinds.rim.color = c; kinds.rim.roughness = 0.3 + 0.6 * k;
  };
  let tread = false, exhaustAcc = 0, mudAcc = 0, lastRefresh = 0, lastThrottle = 0, rutsDirty = false;
  const qrot = (q: [number, number, number, number], v: [number, number, number]): [number, number, number] => { const [x, y, z, s] = q, tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]); return [v[0] + s * tx + (y * tz - z * ty), v[1] + s * ty + (z * tx - x * tz), v[2] + s * tz + (x * ty - y * tx)]; };
  const updateLamps = (braking: boolean) => {
    if (!lamps) return;
    const on = lampsOn();
    lamps.spots.forEach((l) => { l.visible = on; });
    lamps.tails.forEach((l) => { l.visible = on || braking; l.intensity = braking ? 30 : 6; });
    lampMat.emissive = 0xffe8c0; lampMat.emissiveIntensity = on ? 2.2 : 0;
    tailMat.emissive = 0xff2010; tailMat.emissiveIntensity = braking ? 3 : on ? 0.9 : 0;
  };
  const driveFx = (dt: number, throttle: number) => {
    const ch = car.chassis, cp = ch.position, cq = ch.quaternion as [number, number, number, number], fwd = qrot(cq, [0, 0, 1]), speed = car.speed;
    // wheelspin: how much faster the wheels turn than the car moves
    let wheelSpeed = 0;
    car.wheels.forEach((w) => { wheelSpeed += Math.hypot(w.angularVelocity[0], w.angularVelocity[1], w.angularVelocity[2]); });
    wheelSpeed = (wheelSpeed / 4) * 1.0;
    const slip = Math.max(0, Math.min(1, (wheelSpeed - Math.abs(speed)) / Math.max(6, wheelSpeed))) * (Math.abs(throttle) > 0.1 ? 1 : 0);
    const gs = gearbox.update(dt, speed, Math.abs(throttle), wheelSpeed);
    engine.audio.setEngine(gs.rpm, gs.load);
    updateLamps(input.down('brake') || (throttle < -0.1 && speed > 2));
    // a gear change is heard in the PITCH only: the revs drop (up) or flare (down) as the gearbox changes, no extra sound
    if (lastThrottle > 0.6 && Math.abs(throttle) < 0.1 && gs.rpm > 0.55 && Math.random() < 0.5) engine.audio.exhaustPop([cp[0], cp[1], cp[2]], 0.5 + gs.rpm);
    lastThrottle = Math.abs(throttle);
    // exhaust: a thin grey breath at idle, a thick plume with revs and throttle, a dark puff when you floor it from low revs
    const ex = qrot(cq, [1.2, -0.45, -4.75]), epos: [number, number, number] = [cp[0] + ex[0], cp[1] + ex[1], cp[2] + ex[2]];
    exhaustAcc += (4 + 70 * gs.rpm * gs.load + 20 * gs.rpm) * dt;
    const n = Math.floor(exhaustAcc); exhaustAcc -= n;
    if (n > 0) {
      const heavy = gs.load > 0.8 && gs.rpm < 0.55 && Math.random() < 0.4;
      engine.effects.burst({ position: epos, count: n, style: heavy ? 'darkSmoke' : 'exhaust', speed: [1 + 2 * gs.rpm, 2.5 + 5 * gs.rpm * gs.load], direction: [-fwd[0], 0.35, -fwd[2]], spread: 0.35, life: [0.8, 1.6 + gs.load], size: [0.25 + 0.2 * gs.load, 0.9 + 1.3 * gs.load * gs.rpm], gravity: -0.6, drag: 1.4, radius: 0.1 });
    }
    // wheels: mud takes grip and holds the tyre; a spinning wheel throws it and digs
    let mudAny = 0;
    car.wheels.forEach((wb, i) => {
      const p = wb.position, mud = gen.mudAt(p[0], p[2]);
      wb.friction = GRIP * (1 - 0.3 * mud);
      mudAny = Math.max(mudAny, mud);
      if (waterDepth(p[0], p[2]) > 0.4) return;
      if (mud > 0.25 && (Math.abs(speed) > 1.5 || slip > 0.2)) {
        const r = wheelRut[i];
        if (Math.hypot(p[0] - r.x, p[2] - r.z) > 0.45) {
          r.x = p[0]; r.z = p[2];
          const base = gen.height(p[0], p[2]), sink = (0.07 + 0.2 * slip + 0.05 * Math.min(1, Math.abs(speed) / 20)) * mud;      // cells: a spinning wheel digs fast, and the mud is only so deep
          if (terrain.heightAt(p[0], p[2]) > base - 0.5) terrain.raise(p[0], p[2], 0.9, -sink);                                                                                              // one narrow trench per tyre
          const px = -fwd[2], pz = fwd[0], pl = Math.hypot(px, pz) || 1;                                                                  // a berm of pushed-up mud on each side of the rut
          const side = Math.sign((p[0] - cp[0]) * px + (p[2] - cp[2]) * pz) || 1;                                                          // the berm goes on the OUTSIDE of each tyre only
          terrain.raise(p[0] + (px / pl) * 1.35 * side, p[2] + (pz / pl) * 1.35 * side, 0.8, sink * 0.4);
          // the TREAD: the track is dark and wet, and every stamp alternates dark and churned bars across it, so the tyre's pattern reads along the rut
          terrain.paint(p[0], p[2], 1.0, tread ? 0x0e0905 : 0x241a10, 0.95 * mud, 0.8);
          tread = !tread;
          rutsDirty = true;
        }
      }
      if (slip > 0.2 && i >= 2) {                                                  // the driven wheels throw what they stand in: mud, or dust on dry ground
        mudAcc += (mud > 0.25 ? 40 : 12) * slip * dt;
        const k = Math.floor(mudAcc); mudAcc -= k;
        if (k > 0) engine.effects.burst({ position: [p[0], p[1] - 0.5, p[2]], count: k, style: mud > 0.25 ? 'mudSpray' : 'dust', speed: [3, 4 + 6 * slip], direction: [-fwd[0] * 0.8, 0.9, -fwd[2] * 0.8], spread: 0.4, life: [0.5, 1.1], size: mud > 0.25 ? [0.25, 0.6] : [0.5, 1.8], gravity: mud > 0.25 ? 16 : -0.3, drag: 0.4, radius: 0.3 });
      }
    });
    if ((rutsDirty || terrain.pendingChunks > 0) && performance.now() - lastRefresh > 110) { terrain.refresh(false, 1); rutsDirty = false; lastRefresh = performance.now(); }       // one chunk at a time: a rebuild costs milliseconds
    const inWater = car.wheels.some((wb) => waterDepth(wb.position[0], wb.position[2]) > 0.4);
    mudCoat = Math.max(0, Math.min(1.2, mudCoat + (mudAny > 0.25 && (Math.abs(speed) > 1 || slip > 0.2) ? 0.25 * mudAny * dt * (1 + 2 * slip) : -0.004 * dt - (inWater ? 0.4 * dt : 0))));
    applyCoat();
    engine.audio.setTyres(Math.min(1, Math.abs(speed) / 40), mudAny > 0.25 ? 1 : maskAt(cp[0], cp[2]) > 0 ? 0.35 : 0.8);
  };

  // ---- sound: wind, rain, birds, crickets, footsteps and the car's tyres (all synthesised; starts on the first click or key press). `engine.audio` is made now so it listens for that first gesture
  const ambience = new Ambience(engine.audio);
  const surfaceAt = (x: number, z: number, inside: boolean): 'grass' | 'dirt' | 'gravel' | 'wood' | 'water' => inside ? 'wood' : waterDepth(x, z) > 0.25 ? 'water' : maskAt(x, z) > 0 ? 'dirt' : 'grass';
  engine.onFrame((dt) => {
    if (mode !== 'drive') updateLamps(false);
    if (!talking) fps.update(dt);
    if (mode === 'drone') updateDrone(dt);
    else if (fadeOut > 0) { fadeOut = Math.max(0, fadeOut - dt); showStatic(fadeOut / 0.35 * 0.9); }
    gunCool = Math.max(0, gunCool - dt); decals.update(dt);
    { const tk = performance.now() / 1000; for (const k of keyPickups) { k.mesh.quaternion = yawQ(tk * 1.8 + k.x); k.mesh.position = [k.x, terrain.heightAt(k.x, k.z) + 0.95 + Math.sin(tk * 2.2 + k.z) * 0.12, k.z]; } }                  // keys turn and bob
    vm.visible = gunOn && mode === 'walk' && !talking;
    handsVm.visible = !!freeArms && !gunOn && mode === 'walk' && !talking;
    fps.fov = ((72 - 20 * vm.aimT) * Math.PI) / 180;                                                                     // aiming zooms the view a little
    fps.canLean = vm.visible && vm.aiming;                                                           // Q / E lean while aiming (E still opens doors otherwise)
    if (vm.visible) { const sp = Math.hypot(fps.x - lastWalk[0], fps.z - lastWalk[1]) / Math.max(dt, 1e-3); vm.sprinting = sp > 11 && !vm.aiming; arms?.update(dt, sp > 1.5 || vm.aiming); vm.update(dt, { eye: [fps.eyeX, fps.eyeY, fps.eyeZ], yaw: fps.yaw, pitch: fps.pitch, roll: fps.lean * fps.leanRoll, speed: sp, grounded: fps.grounded }); }
    if (handsVm.visible) { const sp = Math.hypot(fps.x - lastWalk[0], fps.z - lastWalk[1]) / Math.max(dt, 1e-3); handsVm.sprinting = sp > 11; freeArms?.update(dt, sp > 1.5);
      // RUNNING (not walking) swings the arms in tandem: one hand goes forward while the other comes back, straight along the view (no lift, no tilt), a stride per two steps; walking leaves them still
      if (freeArms) { const run = handsVm.sprintT; if (run > 0.02) swingPhase += sp * dt * 0.34; const w = Math.sin(swingPhase) * 0.24 * run;
        freeArms.nudge('right', [0, 0, w]);
        freeArms.nudge('left', [0, 0, -w]); }
      handsVm.update(dt, { eye: [fps.eyeX, fps.eyeY, fps.eyeZ], yaw: fps.yaw, pitch: fps.pitch, roll: fps.lean * fps.leanRoll, speed: sp, grounded: fps.grounded }); }
    {
      const p = mode === 'drive' ? car.chassis.position : mode === 'walk' ? [fps.x, fps.feetY, fps.z] as [number, number, number] : engine.camera.target, ins = mode === 'walk' && [...liveB.values()].some((l) => l.b.near(p[0], p[2], 3) && l.b.inside(p[0], p[2]));
      ambience.update(dt, { hour: clock.time, weather: clock.weather, listener: [p[0], p[1] + 1.5, p[2]], inside: ins, exposure: mode === 'drive' ? Math.min(0.5, Math.abs(car.speed) / 90) : 0 });
      if (mode === 'walk' && !talking) ambience.step(dt, [fps.x, fps.feetY, fps.z], fps.grounded, surfaceAt(fps.x, fps.z, ins), Math.hypot(fps.x - (lastWalk[0]), fps.z - lastWalk[1]) / Math.max(dt, 1e-3) > 10 ? 4.4 : 3.2);
      lastWalk = [fps.x, fps.z];
    }
    if (camOwned && mode !== 'drive') { engine.camera.override = null; camOwned = false; }       // only the car's own override (the walking camera sets its own)
    if (mode === 'drive') {
      const throttle = input.axis('move.y'), steer = input.axis('move.x');
      car.drive(throttle, steer, input.down('brake') ? 1 : 0);
      const p = car.chassis.position, qn = car.chassis.quaternion;
      const fx = 2 * (qn[0] * qn[2] + qn[3] * qn[1]), fz = 1 - 2 * (qn[0] * qn[0] + qn[1] * qn[1]);
      let dy = Math.atan2(fx, fz) + Math.PI - engine.camera.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      engine.camera.yaw += dy * 0.06;
      engine.camera.target = [p[0], p[1] + 1.5, p[2]];
      engine.camera.distance = camView === 1 ? 9 : 16; engine.camera.pitch = camView === 1 ? 0.12 : 0.22;
      // C cycles the views: 0 chase, 1 low chase, 2 bonnet. The first person ones ride the body (its quaternion, a little smoothed) and look along it.
      if (camView >= 2) {
        const q = qn as [number, number, number, number], loc: [number, number, number] = [0, 2.15, 3.3];
        const o = qrot(q, loc), fw = qrot(q, [0, 0.03, 1]);
        const eye: [number, number, number] = [p[0] + o[0], p[1] + o[1], p[2] + o[2]];
        engine.camera.override = { eye, target: [eye[0] + fw[0] * 20, eye[1] + fw[1] * 20, eye[2] + fw[2] * 20], fov: 1.2, near: 0.15 }; camOwned = true;
      } else if (camOwned) { engine.camera.override = null; camOwned = false; }
      speedo.set(Math.round(Math.abs(car.speed) * 0.5 * 3.6) + ' km/h'); speedBar.value = Math.abs(car.speed) / 45;
      tm('driveFx', () => driveFx(dt, throttle));
    } else { car.drive(0, 0, 0.4); speedo.set(''); speedBar.value = 0; engine.audio.setEngine(null); engine.audio.setTyres(0); }
    const now = performance.now();
    for (let i = falling.length - 1; i >= 0; i--) {
      const f = falling[i];
      f.meshes[1].position = f.meshes[0].position; f.meshes[1].quaternion = f.meshes[0].quaternion;        // the crown rides the trunk
      if (now - f.born > 4500 || f.body.sleeping) { cutLogs(f); falling.splice(i, 1); }
    }
    tm('damage', () => damage.update(dt));
    if ((frameN & 15) === 0) tm('hud', refreshHud);
    { const cp = car.chassis.position, wd = waterDepth(cp[0], cp[2]); if (wd > 0.6) { const k = Math.max(0, 1 - 1.4 * dt), v = car.chassis.velocity; car.chassis.velocity = [v[0] * k, v[1], v[2] * k]; } }   // wading: the water drags the car
    trunkClock += dt;
    if (trunkClock > 0.2) { trunkClock = 0; const p = mode === 'walk' ? [fps.x, fps.z] : [car.chassis.position[0], car.chassis.position[2]]; tm('trunks', () => updateTrunks(p[0], p[1])); }
    const { viewProj, eye } = engine.camera.matrices(canvas.width / Math.max(1, canvas.height));
    const k = Math.max(0.35, base * (1 - 0.15 * engine.budget.status().level));
    const fx = mode === 'walk' ? fps.x : engine.camera.target[0], fz = mode === 'walk' ? fps.z : engine.camera.target[2];
    if (mode === 'walk') { const wd = waterDepth(fps.x, fps.z); fps.walk = wd > 0.8 ? 3.5 : 7; fps.run = wd > 0.8 ? 6 : 15; }          // wading and swimming are slow
    nightNow = clock.elevation < 0.1 ? 1 : 0;
    tm('buildings', () => { animateBuildings(dt, fx, fz); if ((frameN & 15) === 3) syncBuildings(fx, fz); if ((frameN & 31) === 11) syncRuins(fx, fz); });
    if ((frameN & 15) === 11) tm('props', () => syncProps(fx, fz));
    runBreaks();
    if ((frameN & 15) === 7) tm('syncLife', () => syncLife(fx, fz));
    tm('life', () => updateLife(dt, fx, fz));
    if (mode === 'walk' && !talking) { const n = nearestNpc(fps.x, fps.z, 9), dr = (() => { let b = 99; for (const l of liveB.values()) { if (!l.b.near(fps.x, fps.z, 10)) continue; const q = l.b.nearestDoor(fps.x, fps.z, 8); if (q && q.distance < b) b = q.distance; } return b; })(); interactHint.set(n && Math.hypot(n.npc.x - fps.x, n.npc.z - fps.z) < dr ? 'E  talk to ' + n.npc.persona.name : dr < 99 ? 'E  open / close the door' : ''); } else if (!talking) interactHint.set('');
    propMat.glass.emissiveIntensity = nightNow ? 3 : 0;
    bm.glassLit.emissiveIntensity = nightNow ? 1.6 : 0;
    engine.renderer.shadowFocus = { center: [fx, terrain.heightAt(fx, fz) + 3, fz], radius: mode === 'orbit' ? 180 : 145 };       // the sun's shadows follow you (the default covers the particle grid round the origin, which is nowhere near once you have travelled)
    // the world's regions are made ahead of you (one per frame, ~20-45 ms each): a region further out than the far forest reaches, so nothing ever makes one inside a cell or a terrain scroll; when a frame ran long it waits (at most 3 frames)
    tm('gen.prepare', () => { if (dt < 0.03 || ++prepSkip > 3) { prepSkip = 0; gen.prepare(fx, fz, 4, 1); } });
    if (carvePending) { carvePending = false; tm('carve', carveHorizon); }
    tm('terrain.follow', () => terrain.follow(fx, fz, 0.85));       // one chunk per scroll, the strip sampled ahead of time (Terrain.prefetch)
    tm('horizon', () => horizon.follow(fx, fz, 1.2));
    if ((frameN++ & 31) === 0) { tm('prune', () => gen.prune(fx, fz, 5)); tm('water', syncWater); }
    tm('fields', () => { const slice = dt > 0.03 ? 0.8 : 1.5; for (const f of fields) { f.quality = k; f.buildMs = slice; f.queueBoost = 1; if (perfOn) tm('f' + fields.indexOf(f), () => f.update(eye[0], eye[2], viewProj)); else f.update(eye[0], eye[2], viewProj); } });       // the plants share the frame: 15 fields each took 3-4 ms while you drove (6 ms a frame in all)
  });
  await loadStep('Growing the first trees', 0.97);
  for (const f of fields) f.update(cx, cz);
  await loadStep('Ready', 1);

  engine.start();
  (window as unknown as { __started: boolean }).__started = true;
  (window as unknown as { __example: unknown }).__example = { loadLog, loadLongTasks, engine, terrain, physics, gearbox, kinds, fields, get mudCoat() { return mudCoat; }, get sites() { return gen.sites(); }, perf, gen, liveR, syncRuins, horizon, rocks, boulders, bushes, flowers, reeds, lilies, fallenLogs, mushrooms, outcrops, liveB, liveP, syncProps, collideProps, waterMeshes, liveN, liveA, openDialogue, closeDialogue, pickTopic, get talking() { return talking; }, dlg, nearestNpc, syncLife, debris, bodyOwner, pendingBreaks, useDoor, syncBuildings, clock, placeCar, grass, oaks, birches, spruces, farOaks, farSpruces, fps, car, roads, buildRoad, finishRoad, maskAt, chop, useTool, setMode, get mode() { return mode; }, falling, logs, stumps, get rivers() { return [...gen.rivers().map((r) => r.river), ...playerRivers]; }, addRiver, waterDepth, get damage() { return damage; }, get tool() { return tool; }, set tool(v: number) { tool = v; refreshHud(); }, locks: { locks, inv, keyPickups }, drone, freeArms, combat: { arms, fps, shoot, get cool() { return gunCool; }, get gunOn() { return gunOn; }, killNpc, worldQ, decals, vm, liveN, setGun: (v: boolean) => { gunOn = v; }, get shots() { return shots; } } };
}

main().catch((e) => {
  document.getElementById('idev-loading')?.remove();
  const el = document.getElementById('err')!;
  el.style.display = 'grid';
  el.textContent = String(e?.message ?? e);
});
