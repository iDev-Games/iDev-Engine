import { Engine, Material, Mesh, STATE, geometryFromModel, lowPolyPerson, meshesFromModel, poseVillager, proceduralMaterial, type SoldierInit } from '../../src/index';
import { lowPolyHatchback } from '../../src/modeling/lowpolyCar';
import { lowPolyTree } from '../../src/modeling/lowpolyTree';

// Low-poly characters built from placed vertices (modeling/lowpolyHuman.ts), running as real animated crowd units: a block of faceted
// legionaries marching, with a few bare-chested brawlers walking beside them. They use the same skeleton and clips as every other unit.
async function main() {
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const engine = await Engine.create(canvas);
  if (new URLSearchParams(location.search).get('car') !== null) { await showCar(engine); return; }
  if (new URLSearchParams(location.search).get('tree') !== null) { await showTrees(engine); return; }
  if (new URLSearchParams(location.search).get('people') !== null) { await showPeople(engine); return; }
  const legion = await engine.addCrowd('lowpoly-legionary', 256);
  const brawlers = await engine.addCrowd('lowpoly-brawler', 32);

  const soldiers: SoldierInit[] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 6; c++) {
    const x = 68 + (c - 2.5) * 3.0, z = 40 - r * 3.2;
    soldiers.push({ x, z, heading: 0, team: 0, state: STATE.hold, tx: x, tz: z, speedMul: 0.8 });
  }
  legion.spawn(soldiers);
  const bs: SoldierInit[] = [];
  for (let i = 0; i < 3; i++) bs.push({ x: 52 + i * 2.6, z: 38 + (i % 2) * 2, heading: 0, team: 1, state: STATE.hold, tx: 52, tz: 38 });
  brawlers.spawn(bs);

  engine.camera.target = [62, 2.0, 38];
  engine.camera.distance = 20; engine.camera.pitch = 0.16; engine.camera.yaw = 0.35;
  engine.renderer.shadowFocus = { center: [64, 0, 40], radius: 40 };
  engine.start();
  (window as unknown as { __started: boolean }).__started = true;
  (window as unknown as { __example: unknown }).__example = { engine, legion, brawlers };
}
main().catch((e) => { document.getElementById('idev-loading')?.remove(); const el = document.getElementById('err')!; el.style.display = 'grid'; el.textContent = String(e?.message ?? e); });

// ?car=1: the hatchback (modeling/lowpolyCar.ts), one material per kind of part (the part names start with the material: glass, tyre, rim, chrome, dark, light)
async function showCar(engine: Engine) {
  const def = lowPolyHatchback();
  const kinds: Record<string, Material> = {
    paint: proceduralMaterial(engine.device, 'paint', { color: 0xffffff, roughness: 0.55, clearcoat: 1, bump: 0 }),
    glass: new Material({ color: 0xffffff, roughness: 0.04, metalness: 0.3, clearcoat: 1 }),
    tyre: proceduralMaterial(engine.device, 'rubber', { color: 0xffffff }),
    rim: new Material({ color: 0xffffff, roughness: 0.3, metalness: 1 }),
    chrome: new Material({ color: 0xffffff, roughness: 0.18, metalness: 1 }),
    dark: new Material({ color: 0xffffff, roughness: 0.6 }),
    light: new Material({ color: 0xffffff, roughness: 0.1, metalness: 0.4 }),
    plate: new Material({ color: 0xffffff, roughness: 0.5 }),
    decal: new Material({ color: 0xffffff, roughness: 0.45, metalness: 0.1 }),
  };
  const kindOf = (name: string) => { const k = name.split('.')[0]; return k in kinds ? k : 'paint'; };
  let triangles = 0;
  for (const kind of Object.keys(kinds)) {
    const parts = def.parts.filter((p) => kindOf(p.name) === kind);
    if (!parts.length) continue;
    const geo = geometryFromModel({ ...def, parts });
    triangles += geo.indexCount / 3;
    engine.scene.add(new Mesh(geo, kinds[kind]));
  }
  engine.camera.target = [0, 1.3, 0]; engine.camera.distance = 11; engine.camera.pitch = 0.16; engine.camera.yaw = 0.75;
  engine.start();
  (window as unknown as { __started: boolean }).__started = true;
  (window as unknown as { __example: unknown }).__example = { engine, car: def, triangles };
}

// ?tree=1: five seeds of the welded-branch tree (modeling/lowpolyTree.ts), one material per kind of part (bark, leaf)
async function showTrees(engine: Engine) {
  const kinds: Record<string, Material> = {
    bark: proceduralMaterial(engine.device, 'bark', { color: 0xffffff, tile: 1.4 }),
    leaf: new Material({ color: 0xffffff, roughness: 0.85 }),
  };
  let triangles = 0;
  const defs = [1, 2, 3, 4, 5].map((seed) => lowPolyTree({ seed }));
  defs.forEach((def, n) => {
    for (const kind of Object.keys(kinds)) {
      const parts = def.parts.filter((p) => p.name.split('.')[0] === kind);
      if (!parts.length) continue;
      const geo = geometryFromModel({ ...def, parts });
      triangles += geo.indexCount / 3;
      const mesh = new Mesh(geo, kinds[kind]);
      mesh.position = [(n - 2) * 6, 0, 0];
      engine.scene.add(mesh);
    }
  });
  engine.camera.target = [0, 4, 0]; engine.camera.distance = 26; engine.camera.pitch = 0.1; engine.camera.yaw = 0.3;
  engine.start();
  (window as unknown as { __started: boolean }).__started = true;
  (window as unknown as { __example: unknown }).__example = { engine, trees: defs, triangles };
}

// ?people=1: five people from a seed (modeling/person.ts) as CPU-posed rigs (meshesFromModel nested): SKINNED by default (the elbows, knees, waist and neck bend as one skin, the rig
// of the world example's villagers can use this), ?rigid=1 for the old one mesh per joint to compare. A walk cycle from poseVillager drives the joint nodes every frame.
async function showPeople(engine: Engine) {
  const q = new URLSearchParams(location.search), skinned = q.get('rigid') === null, speed = Number(q.get('speed') ?? 1), phase = Number(q.get('phase') ?? NaN);
  const mat = new Material({ color: 0xffffff, roughness: 0.8 });
  const people = [3, 8, 14, 21, 30].map((seed, i) => {
    const def = lowPolyPerson({ seed });
    const rig = meshesFromModel(def, { materials: { paint: mat }, nested: true, skinned, root: 'pelvis' });
    const pelvisY = def.joints.find((j) => j.name === 'pelvis')!.offset[1];
    rig.body.position = [(i - 2) * 3.2, pelvisY, 0];
    engine.scene.add(rig.body);
    return { rig, pelvisY, phase: i * 0.17 };
  });
  let triangles = 0;
  for (const p of people) p.rig.body.traverse((o) => { if (o instanceof Mesh) triangles += o.geometry.indexCount / 3; });
  const t0 = performance.now();
  const frame = () => {
    const t = (performance.now() - t0) / 1000;
    for (const p of people) {
      const cycle = Number.isNaN(phase) ? t * 0.9 * speed + p.phase : phase + p.phase, pose = poseVillager(cycle, 1, false, t);
      for (const [k, v] of Object.entries(pose)) { if (k.startsWith('_')) continue; const n = p.rig.nodes![k]; if (n) n.setEuler(v[0], v[1], v[2]); }
      p.rig.body.position[1] = p.pelvisY + (pose._bob?.[0] ?? 0);
    }
    requestAnimationFrame(frame);
  };
  frame();
  engine.camera.target = [Number(q.get('tx') ?? 0), Number(q.get('ty') ?? 1.9), 0]; engine.camera.distance = Number(q.get('dist') ?? 17); engine.camera.pitch = 0.1; engine.camera.yaw = Number(q.get('yaw') ?? 0.25);
  engine.start();
  (window as unknown as { __started: boolean }).__started = true;
  (window as unknown as { __example: unknown }).__example = { engine, people, skinned, triangles };
}
