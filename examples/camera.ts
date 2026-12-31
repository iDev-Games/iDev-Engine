import {
  Engine, Geometry, Group, InstancedMesh, Material, Mesh, Texture, TREE_SPECIES,
  barkTextures, boxGeometry, cylinderGeometry, generateTree, leafTexture, planeGeometry, torusGeometry,
} from '../src/index';

// THE CAMERA: motion vectors and motion blur, a flat mirror, colour grading and backlit conifers. A little engine runs a loop of track past a wind pump and a
// standing mirror, among spruces and pines (`generateTree(..., { fronds: true })` with `translucency`).
//
// B motion blur (off / film / long), G colour grade, C chase camera, drag to orbit, wheel zoom.

const MID = 64, TRACK = 20;

async function main() {
  const engine = await Engine.create(document.getElementById('c') as HTMLCanvasElement, { particles: false });
  const d = engine.device, input = engine.input, ui = engine.ui;
  engine.renderer.taa = true;
  engine.renderer.motionBlur.strength = 0.5;
  engine.renderer.sun = { direction: [-0.55, 0.34, -0.76], intensity: 1.1 };          // low, and behind the trees you look at
  engine.renderer.shadowFocus = { center: [MID, 0, MID], radius: 60 };

  // ---------------------------------------------------------------------------------------------------------------- the trees
  const leaf = leafTexture('frond', 3), frond = Texture.fromPixels(d, leaf.width, leaf.height, leaf.rgba);
  const needles = new Material({ color: 0xffffff, map: frond, alphaCutoff: 0.4, roughness: 0.85, keepNormals: true, translucency: 1, wind: { strength: 0.25, scale: 0.12, speed: 1.4, height: 30 } });
  const barkPixels = barkTextures('conifer');
  const bark = new Material({
    color: 0xffffff, roughness: 0.95,
    map: Texture.fromPixels(d, barkPixels.width, barkPixels.height, barkPixels.albedo),
    normalMap: Texture.fromPixels(d, barkPixels.width, barkPixels.height, barkPixels.normal, { srgb: false }),
  });
  let seed = 9;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const trees = [['spruce', 3], ['spruce', 8], ['pine', 5]] as const, spots: [number, number, number, number][][] = trees.map(() => []);
  for (let i = 0; i < 260; i++) {
    const a = rnd() * Math.PI * 2, r = 36 + rnd() * 44;
    spots[Math.floor(rnd() * trees.length)].push([MID + Math.sin(a) * r, MID + Math.cos(a) * r, rnd() * Math.PI * 2, 0.55 + rnd() * 0.45]);
  }
  trees.forEach(([species, s], v) => {
    const t = generateTree(TREE_SPECIES[species], s, { fronds: true });
    for (const [data, material] of [[t.trunk, bark], [t.leaves, needles]] as const) {
      const m = new InstancedMesh(new Geometry(data), material, spots[v].length);
      spots[v].forEach(([x, z, yaw, sc], i) => m.setTRSAt(i, [x, 0, z], [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], [sc, sc, sc]));
      engine.scene.add(m);
    }
  });

  // ---------------------------------------------------------------------------------------------------------------- the track and the engine
  const steel = new Material({ color: 0x8a93a2, roughness: 0.4, metalness: 0.85 }), wood = new Material({ color: 0x5a3c26, roughness: 0.9 }),
    red = new Material({ color: 0xb8281e, roughness: 0.4, metalness: 0.4 }), black = new Material({ color: 0x17181b, roughness: 0.6, metalness: 0.3 }),
    brass = new Material({ color: 0xd9a63a, roughness: 0.3, metalness: 0.9 }), white = new Material({ color: 0xe8e6df, roughness: 0.6 });
  const box = (parent: { add(...o: Mesh[]): unknown }, mat: Material, sx: number, sy: number, sz: number, x: number, y: number, z: number) => {
    const m = new Mesh(boxGeometry(sx, sy, sz), mat);
    m.position = [x, y, z];
    parent.add(m);
    return m;
  };
  for (const r of [TRACK - 0.9, TRACK + 0.9]) { const rail = new Mesh(torusGeometry(r, 0.09, 6, 160), steel); rail.position = [MID, 0.3, MID]; engine.scene.add(rail); }
  const sleepers = new InstancedMesh(boxGeometry(3, 0.2, 0.55), wood, 120);
  for (let i = 0; i < 120; i++) {
    const a = (i / 120) * Math.PI * 2, yaw = a + Math.PI / 2;
    sleepers.setTRSAt(i, [MID + Math.sin(a) * TRACK, 0.1, MID + Math.cos(a) * TRACK], [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], [1, 1, 1]);
  }
  engine.scene.add(sleepers);

  const train = new Group(), wheels: Group[] = [];
  box(train, red, 2.4, 0.5, 5.4, 0, 1.6, 0);                                    // frame
  const boiler = new Mesh(cylinderGeometry(0.9, 0.9, 3, 28), black);
  boiler.position = [0, 2.7, 0.9]; boiler.setEuler(Math.PI / 2, 0, 0);
  const funnel = new Mesh(cylinderGeometry(0.42, 0.28, 1.4, 20), black);
  funnel.position = [0, 4.1, 1.8];
  train.add(boiler, funnel);
  box(train, red, 2.3, 2.1, 1.8, 0, 2.9, -1.6);                                 // cab
  box(train, brass, 2.5, 0.2, 2.1, 0, 4.05, -1.6);
  for (const x of [-1.15, 1.15]) for (const z of [-1.7, 0, 1.7]) {
    const wheel = new Group(), tyre = new Mesh(torusGeometry(0.72, 0.14, 10, 28), steel);
    wheel.position = [x, 1.15, z];
    tyre.setEuler(0, 0, Math.PI / 2);                                           // the torus lies flat: stand it up, axle along x
    wheel.add(tyre);
    for (let s = 0; s < 3; s++) box(wheel, white, 0.12, 0.12, 1.4, 0, 0, 0).setEuler((s / 3) * Math.PI, 0, 0);
    wheels.push(wheel);
    train.add(wheel);
  }
  engine.scene.add(train);

  // ---------------------------------------------------------------------------------------------------------------- the wind pump
  const pump = new Group(), rotor = new Group();
  pump.position = [MID + 6, 0, MID - 4];
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) box(pump, steel, 0.22, 11, 0.22, x, 5.5, z);
  box(pump, wood, 2.6, 0.3, 2.6, 0, 11, 0);
  rotor.position = [0, 12, 1.6];
  for (let i = 0; i < 6; i++) {
    const arm = new Group();
    arm.setEuler(0, 0, (i / 6) * Math.PI * 2);
    box(arm, white, 0.7, 3.4, 0.08, 0, 2.3, 0);
    box(arm, red, 0.72, 0.7, 0.1, 0, 3.7, 0);
    rotor.add(arm);
  }
  pump.add(rotor);
  engine.scene.add(pump);

  // ---------------------------------------------------------------------------------------------------------------- the mirror
  const glass = { w: 9, h: 5.5 }, at: [number, number, number] = [MID - 8, 8.2, MID + 9], facing = 0.95;      // radians: the way its face points
  const normal: [number, number, number] = [Math.sin(facing), 0, Math.cos(facing)];
  const view = engine.renderer.addView({ width: 640, height: 392 });
  const stand = new Group(), pane = new Mesh(planeGeometry(glass.w, glass.h), view.material());
  stand.position = at; stand.setEuler(0, facing, 0);
  pane.setEuler(Math.PI / 2, 0, 0);
  pane.position = [0, 0, 0.14];
  stand.add(pane);
  box(stand, black, glass.w + 0.6, glass.h + 0.6, 0.2, 0, 0, 0);
  box(stand, black, 0.3, 5.4, 0.3, -3.6, -5.5, 0);
  box(stand, black, 0.3, 5.4, 0.3, 3.6, -5.5, 0);
  engine.scene.add(stand);

  // ---------------------------------------------------------------------------------------------------------------- the camera and the loop
  const cam = engine.camera;
  cam.target = [MID - 2, 4, MID + 2];
  cam.distance = 31; cam.pitch = 0.2; cam.yaw = 0.62;
  cam.minDistance = 8;
  let s = 0, chase = false, blur = 1, look = 0;
  const BLURS = [0, 0.5, 1], LOOKS = [
    { name: 'neutral', exposure: 1, contrast: 1, saturation: 1, temperature: 0, shadows: 0x808080, highlights: 0x808080 },
    { name: 'golden hour', exposure: 1.05, contrast: 1.08, saturation: 1.08, temperature: 0.45, shadows: 0x78808c, highlights: 0x948878 },
    { name: 'cold film', exposure: 0.95, contrast: 1.15, saturation: 0.72, temperature: -0.45, shadows: 0x70848e, highlights: 0x8a847c },
  ];
  const label = ui.text('', { anchor: 'top-right' });
  const say = () => label.set(`B motion blur ${['off', 'film', 'long'][blur]} · G ${LOOKS[look].name} · C ${chase ? 'free' : 'chase'} camera`);
  const set = (o: { blur?: number; look?: number; chase?: boolean }) => {
    if (o.blur !== undefined) { blur = o.blur; engine.renderer.motionBlur.strength = BLURS[blur]; }
    if (o.look !== undefined) { look = o.look; const { name: _name, ...g } = LOOKS[look]; engine.renderer.grade = g; }
    if (o.chase !== undefined) { chase = o.chase; if (!chase) cam.override = null; engine.renderer.resetMotion(); }
    say();
  };
  say();
  input.bind('blur', 'b'); input.bind('grade', 'g'); input.bind('chase', 'c');
  const SPEED = 15;                                                                              // cells a second
  engine.onFrame((dt) => {
    if (input.pressed('blur')) set({ blur: (blur + 1) % 3 });
    if (input.pressed('grade')) set({ look: (look + 1) % LOOKS.length });
    if (input.pressed('chase')) set({ chase: !chase });
    s += SPEED * dt;
    const a = s / TRACK, x = MID + Math.sin(a) * TRACK, z = MID + Math.cos(a) * TRACK, heading = a + Math.PI / 2;
    train.position = [x, 0, z];
    train.quaternion = [0, Math.sin(heading / 2), 0, Math.cos(heading / 2)];
    for (const w of wheels) w.setEuler(s / 0.86, 0, 0);
    rotor.setEuler(0, 0, (s / SPEED) * 17);
    if (chase) cam.override = { eye: [MID + Math.sin(a - 0.5) * (TRACK + 7), 6, MID + Math.cos(a - 0.5) * (TRACK + 7)], target: [x, 2.4, z] };
    const eye = cam.matrices(1).eye;
    view.enabled = (eye[0] - at[0]) * normal[0] + (eye[2] - at[2]) * normal[2] > 0;               // not from behind
    view.reflect(eye, [at[0] + normal[0] * 0.14, at[1], at[2] + normal[2] * 0.14], normal, glass.w, glass.h);
  });
  engine.start();
  (window as unknown as { __example: unknown }).__example = { engine, set, view, train, rotor };
  (window as unknown as { __started: boolean }).__started = true;
}

main().catch((e) => {
  console.error(e);
  const el = document.getElementById('err');
  if (el) el.textContent = String(e);
  (window as unknown as { __error: string }).__error = String(e);
});
