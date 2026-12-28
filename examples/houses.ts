import { Engine, Geometry, Group, Mesh, DayNight, PointLight, Building, buildBuilding, buildingMaterials, planBuilding, boxGeometry, Material, fenceModel, wallModel, lampModel, signModel, wellModel, proceduralMaterial, buildRuin, type BuildingKind, type PropModel } from '../src/index';

// A house on a flat lawn, for looking at. ?seed=3 ?kind=house|shed|barn ?view=out|in|up|furniture ?time=15 ?wear=0
async function main() {
  const q = new URLSearchParams(location.search), seed = Number(q.get('seed') ?? 3), kind = (q.get('kind') ?? 'house') as BuildingKind, view = q.get('view') ?? 'out';
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const engine = await Engine.create(canvas);
  const clock = new DayNight(engine.renderer, { time: Number(q.get('time') ?? 15), weather: 0, dayLength: 1e9 });
  engine.onFrame((dt) => clock.update(dt));
  const cam = engine.camera;
  const lawn = new Mesh(boxGeometry(160, 1, 160), new Material({ color: 0x5f7a3c, roughness: 0.95 })); lawn.position = [0, -1, 0]; engine.scene.add(lawn);
  if (view === 'ruin') {                                                          // an abandoned concrete frame to fly through (?seed=)
    const d = engine.device, ruin = buildRuin(seed), g = new Group();
    const mats = { concrete: proceduralMaterial(d, 'concrete', { color: 0xffffff }), metal: proceduralMaterial(d, 'rust', { color: 0xffffff, tile: 2 }), brick: proceduralMaterial(d, 'brick', { color: 0xffffff, tile: 4 }), tags: new Material({ color: 0xffffff, roughness: 0.7 }) };
    for (const [k, geo] of Object.entries(ruin.batches)) { const m = new Mesh(new Geometry(geo as never), mats[k as keyof typeof mats]); m.castShadow = true; g.add(m); }
    engine.scene.add(g);
    cam.target = [Number(q.get('tx') ?? 0), Number(q.get('ty') ?? 10), Number(q.get('tz') ?? 0)]; cam.distance = Number(q.get('dist') ?? 85); cam.pitch = Number(q.get('pitch') ?? 0.22); cam.yaw = Number(q.get('yaw') ?? 0.7);
    engine.start();
    (window as unknown as { __started: boolean }).__started = true;
    (window as unknown as { __example: unknown }).__example = { engine, ruin };
    return;
  }
  if (view === 'props') {                                                       // the roadside props in a row: fence, wall, lamp, sign, well (?pm=0 for the old flat materials)
    const textured = q.get('pm') !== '0', d = engine.device;
    const mats: Record<string, Material> = textured ? {
      wood: proceduralMaterial(d, 'wood', { color: 0xffffff, tile: 3, bump: 0.8, roughness: 0.8 }), stone: proceduralMaterial(d, 'stone', { color: 0xffffff }),
      metal: proceduralMaterial(d, 'steel', { color: 0xffffff, tile: 2, roughness: 0.55 }), glass: new Material({ color: 0x3a3022, roughness: 0.3, emissive: 0xffc77a, emissiveIntensity: Number(q.get('lamp') ?? 0) }),
      paint: proceduralMaterial(d, 'limewash', { color: 0xffffff, tile: 3 }),
    } : {
      wood: new Material({ color: 0xffffff, roughness: 0.85 }), stone: new Material({ color: 0x8a8782, roughness: 0.9 }), metal: new Material({ color: 0xffffff, roughness: 0.5, metalness: 0.5 }),
      glass: new Material({ color: 0x3a3022, roughness: 0.3 }), paint: new Material({ color: 0xffffff, roughness: 0.85, metalness: 0.15 }),
    };
    const flat = () => 0, put = (m: PropModel, x: number, z: number, yaw = 0) => {
      const g = new Group(); g.position = [x, 0, z]; g.quaternion = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
      for (const [k, geo] of Object.entries(m.batches)) { if (!geo) continue; const mesh = new Mesh(new Geometry(geo as never), mats[k]); mesh.castShadow = true; g.add(mesh); }
      engine.scene.add(g);
    };
    put(fenceModel([[-30, -8], [-18, -8], [-8, -8]], flat), 0, 0); put(wallModel([[-4, -8], [8, -8], [14, -5]], flat, 3), 0, 0);
    put(lampModel(), 0, 0); put(signModel(2), 6, 2, 0.4); put(wellModel(2), -8, 4);
    cam.target = [-6, 3, -2]; cam.distance = Number(q.get('dist') ?? 30); cam.pitch = 0.2; cam.yaw = Number(q.get('yaw') ?? 0.5);
    engine.start();
    (window as unknown as { __started: boolean }).__started = true;
    (window as unknown as { __example: unknown }).__example = { engine };
    return;
  }
  const plan = planBuilding(seed, kind), model = buildBuilding(plan), bm = buildingMaterials(engine.device, { weather: q.get('wear') !== '0' });
  const b = new Building(plan, 0, 0, 0, 0, model), group = new Group();
  const add = (name: keyof typeof bm, g: { positions: number[] | Float32Array }) => { if (!g.positions.length) return; const m = new Mesh(new Geometry(g as never), bm[name]); m.castShadow = true; group.add(m); };
  const B = model.batches;
  for (const k of (view === 'up' ? ['wall', 'boards', 'inner', 'floor', 'trim', 'furniture', 'cloth', 'metal', 'books'] : ['wall', 'boards', 'inner', 'floor', 'roof', 'trim', 'furniture', 'cloth', 'metal', 'books']) as ('wall' | 'boards' | 'inner' | 'floor' | 'roof' | 'trim' | 'furniture' | 'cloth' | 'metal' | 'books')[]) add(k, B[k]);
  void ([ 'trim', 'furniture', 'cloth', 'metal', 'books']);
  add(plan.lit ? 'glassLit' : 'glassDark', B.glass);
  for (const dm of model.doors) { const m = new Mesh(new Geometry(dm.geometry as never), bm.door); m.position = [...dm.pivot] as [number, number, number]; group.add(m); }
  for (const it of model.items) { const m = new Mesh(new Geometry(it.geometry as never), bm.furniture); m.position = [...it.at] as [number, number, number]; m.quaternion = [0, Math.sin(it.rot / 2), 0, Math.cos(it.rot / 2)]; m.castShadow = true; group.add(m); if (it.cloth) { const c = new Mesh(new Geometry(it.cloth as never), bm.cloth); m.add(c); } }
  engine.scene.add(group);
  if (q.get('fill') !== '0') for (const lp of model.lights) engine.scene.add(new PointLight([...lp] as [number, number, number], 0xffe2b8, Number(q.get('fillv') ?? 9), 30));      // the weak warm daytime fill the world demo gives a room you stand in
  const cx = 0, cz = 0, r = Math.max(plan.w, plan.d);
  void cx; void cz;
  const num = (k: string, d: number) => Number(q.get(k) ?? d);
  if (view === 'in') { cam.target = [num('tx', -12), num('ty', 2.4), num('tz', 4.5)]; cam.distance = num('dist', 9); cam.pitch = num('pitch', 0.08); cam.yaw = num('yaw', 1.5); }      // inside a room: the camera is the orbit camera, close to the target
  else if (view === 'up') { cam.target = [0, 2, 0]; cam.distance = r * 1.6; cam.pitch = 1.1; cam.yaw = Number(q.get('yaw') ?? 0.4); }
  else { cam.target = [0, plan.h * 0.45, 0]; cam.distance = num('dist', r * 1.9); cam.pitch = 0.22; cam.yaw = Number(q.get('yaw') ?? 0.7); }
  void b;
  engine.start();
  (window as unknown as { __started: boolean }).__started = true;
  (window as unknown as { __example: unknown }).__example = { engine, plan, model };
}
main().catch((e) => { document.getElementById('idev-loading')?.remove(); const el = document.getElementById('err')!; el.style.display = 'grid'; el.textContent = String(e?.message ?? e); });
