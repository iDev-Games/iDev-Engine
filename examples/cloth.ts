import { Cloth, Engine, Mesh, Material, boxGeometry, cylinderGeometry, makeRig, type Collider, type Rig } from '../src/index';
import { lowPolyFigure } from '../src/advanced';

// CLOTH, HAIR AND ROPE on a windy day: a flag, washing on a line, bunting, a lantern on a rope, a walker with long hair and a cape, and someone turning in a skirt.
//
// W cycles the wind (breeze / gale / still), drag to orbit, wheel zoom.

const MID = 64;

async function main() {
  const engine = await Engine.create(document.getElementById('c') as HTMLCanvasElement, { particles: false });
  const ui = engine.ui;
  engine.renderer.taa = true;
  engine.renderer.sun = { direction: [0.45, 0.62, 0.64], intensity: 1.1 };
  engine.renderer.shadowFocus = { center: [MID, 0, MID], radius: 22 };

  const wood = new Material({ color: 0x5a3c26, roughness: 0.9 }), brass = new Material({ color: 0xd9a63a, roughness: 0.3, metalness: 0.9 });
  const post = (x: number, z: number, h: number) => {
    const m = new Mesh(cylinderGeometry(0.14, 0.18, h, 10), wood);
    m.position = [x, h / 2, z];
    engine.scene.add(m);
    return m;
  };
  const winds = { breeze: [4, 0, 2], gale: [13, 0.5, 6], still: [0, 0, 0] } as const;
  let wind: keyof typeof winds = 'breeze';
  const things: Cloth[] = [];
  const hang = (c: Cloth) => { things.push(engine.addCloth(c)); return c; };
  const blow = () => { for (const c of things) c.sim.wind = [...winds[wind]]; };

  // ---------------------------------------------------------------------------------------------------------------- the yard
  post(MID - 9, MID - 7, 9);
  hang(Cloth.sheet({ topLeft: [MID - 8.86, 8.8, MID - 7], topRight: [MID - 4.6, 8.8, MID - 7], drop: 2.6, columns: 20, rows: 13, pinned: 'left', color: 0xb3232c, drag: 3.5 }));
  post(MID - 2, MID - 8, 5);
  post(MID + 8, MID - 8, 5);
  const line = Cloth.rope({ from: [MID - 2, 4.9, MID - 8], to: [MID + 8, 4.9, MID - 8], slack: 0.01, segments: 30, radius: 0.04, ground: 0 });
  hang(line);
  [[0.6, 0xe8e4da], [4.0, 0x3f6fb0], [7.3, 0xd9b44a]].forEach(([x, color]) => {
    hang(Cloth.sheet({ topLeft: [MID - 2 + x, 4.82, MID - 8], topRight: [MID - 2 + x + 2.1, 4.82, MID - 8], drop: 2.4, columns: 11, rows: 11, pinned: 'corners', color, ground: 0 }));
  });
  for (let i = 0; i < 9; i++) {
    const x = MID - 2 + (i + 0.5) * (10 / 9);
    hang(Cloth.ribbon({ from: [x, 4.86, MID - 7.93], length: 0.9 + (i % 3) * 0.3, width: [0.22, 0.05], color: [0xc0283a, 0x2f8f5b, 0xe0b030][i % 3], ground: 0 }));
  }
  const arm = post(MID + 10, MID + 1, 7);
  const beam = new Mesh(boxGeometry(3, 0.25, 0.25), wood);
  beam.position = [MID + 8.6, 6.9, MID + 1];
  engine.scene.add(beam);
  const lamp = new Mesh(boxGeometry(0.7, 0.9, 0.7), brass);
  engine.scene.add(lamp);
  const swing = Cloth.rope({ from: [MID + 7.3, 6.8, MID + 1], length: 3, segments: 12, drag: 0.15 });
  hang(swing);
  void arm;

  // ---------------------------------------------------------------------------------------------------------------- the people
  const body = (rig: Rig): Collider[] => {
    const n = rig.nodes;
    return [
      { from: { node: n.pelvis }, to: { node: n.spine, at: [0, 0.75, 0] }, radius: 0.34 },
      { at: { node: n.head, at: [0, 0.2, 0] }, radius: 0.29 },
      { from: { node: n.legL_u }, to: { node: n.legL_l, at: [0, -0.8, 0] }, radius: 0.18 },
      { from: { node: n.legR_u }, to: { node: n.legR_l, at: [0, -0.8, 0] }, radius: 0.18 },
    ];
  };
  const walker = makeRig(lowPolyFigure({ coat: 0x2f4a3a, pants: 0x2a2622, hair: 0x8a3b17 }), { scene: engine.scene, skinned: true });
  walker.place(MID, 0, MID + 4, 0);
  const walkerBody = body(walker), spine = walker.nodes.spine;
  hang(Cloth.hair({ on: walker.nodes.head, length: 1.25, locks: 130, color: 0x8a3b17, colliders: walkerBody, ground: 0 }));
  hang(Cloth.sheet({ topLeft: { node: spine, at: [-0.44, 0.96, -0.36] }, topRight: { node: spine, at: [0.44, 0.96, -0.36] }, drop: 2.3, columns: 14, rows: 15, color: 0x5b1f2e, colliders: walkerBody, ground: 0, drag: 1.5 }));

  const dancer = makeRig(lowPolyFigure({ coat: 0xcfc6b4, pants: 0x4a3a34, hair: 0x14100c }), { scene: engine.scene, skinned: true });
  dancer.place(MID - 5, 0, MID + 2, 0);
  const dancerBody = body(dancer);
  hang(Cloth.skirt({ waist: { node: dancer.nodes.pelvis, at: [0, 0.16, 0] }, radius: 0.37, hem: 0.95, length: 1.55, color: 0x2a5a8a, colliders: dancerBody, ground: 0 }));
  hang(Cloth.hair({ on: dancer.nodes.head, length: 0.85, color: 0x17110d, colliders: dancerBody }));
  blow();

  // ---------------------------------------------------------------------------------------------------------------- moving
  let t = 0;
  engine.onFrame((dt) => {
    t += dt;
    // the walker goes round a circle; the dancer turns and stops, turns and stops
    const a = t * 0.5, s = Math.sin(t * 5);
    walker.place(MID + Math.sin(a) * 4.5, Math.abs(Math.cos(t * 5)) * 0.06, MID + 1 + Math.cos(a) * 4.5, a + Math.PI / 2);
    walker.pose({ legL_u: [s * 0.55, 0, 0], legR_u: [-s * 0.55, 0, 0], legL_l: [Math.max(0, -s) * 0.7, 0, 0], legR_l: [Math.max(0, s) * 0.7, 0, 0], armL_u: [-s * 0.4, 0, 0], armR_u: [s * 0.4, 0, 0] });
    const beat = (t % 6) / 6, turn = beat < 0.7 ? beat / 0.7 : 1, yaw = turn * turn * (3 - 2 * turn) * Math.PI * 4;
    dancer.place(MID - 5, 0, MID + 2, yaw);
    dancer.pose({ armL_u: [0, 0, -1.1 - Math.sin(t * 2) * 0.25], armR_u: [0, 0, 1.1 + Math.sin(t * 2) * 0.25] });
    const end = swing.sim.pos, last = swing.sim.count - 1;
    lamp.position = [end[last * 3], end[last * 3 + 1] - 0.45, end[last * 3 + 2]];
  });

  const cam = engine.camera;
  cam.target = [MID, 3, MID];
  cam.distance = 24;
  cam.yaw = 0.25;
  cam.pitch = 0.22;
  cam.minDistance = 4;

  const help = ui.text('', { anchor: 'top-left' });
  const text = () => help.set(`Cloth, hair and rope\nW wind: ${wind}   drag to orbit, wheel zoom`);
  text();
  window.addEventListener('keydown', (e) => {
    if (e.key === 'w' || e.key === 'W') { wind = wind === 'breeze' ? 'gale' : wind === 'gale' ? 'still' : 'breeze'; blow(); text(); }
  });

  const set = (o: { wind?: keyof typeof winds }) => { if (o.wind) { wind = o.wind; blow(); text(); } };
  engine.start();
  (window as unknown as { __example: unknown }).__example = { engine, set, things, walker, dancer };
  (window as unknown as { __started: boolean }).__started = true;
}

main().catch((e) => {
  console.error(e);
  const el = document.getElementById('err');
  if (el) el.textContent = String(e);
  (window as unknown as { __error: string }).__error = String(e);
});
