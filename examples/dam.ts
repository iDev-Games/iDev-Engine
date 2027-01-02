import { Engine, Mesh, Terrain, boxGeometry, proceduralMaterial } from '../src/index';

/** Canyon walls around the 128 x 128 simulation box, so the flood reads as a valley and not a tank: flat inside, cliffs and hills outside. */
function canyon(): Terrain {
  const N = 257, size = 256, o = -64;
  const hash = (x: number, z: number) => { const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return s - Math.floor(s); };
  const vnoise = (x: number, z: number) => { const xi = Math.floor(x), zi = Math.floor(z), fx = x - xi, fz = z - zi, u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz); return (hash(xi, zi) * (1 - u) + hash(xi + 1, zi) * u) * (1 - v) + (hash(xi, zi + 1) * (1 - u) + hash(xi + 1, zi + 1) * u) * v; };
  const h = new Float32Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = o + i * size / (N - 1), z = o + j * size / (N - 1);
    const dx = Math.max(-x, x - 128, 0), dz = Math.max(-z, z - 128, 0), d = Math.hypot(dx, dz);   // distance outside the box
    const lip = z > 128 ? 0.35 : 1;                                                                 // the downstream side is lower
    const wall = Math.min(1, d / 5), rise = Math.min(1, d / 60);
    const rock = (vnoise(x * 0.08, z * 0.08) * 0.7 + vnoise(x * 0.25, z * 0.25) * 0.3);
    h[j * N + i] = d === 0 ? -0.02 : wall * lip * (10 + 10 * rock + 10 * rise);
  }
  return Terrain.fromHeights(h, N, { size, origin: [o, o] });
}

// An arch dam holding back a reservoir, with a village in the valley below. Click the dam to blow a hole in it: the water (200,000
// particles) finds the breach, pours through and floods the village. Bonded voxels, position-based water and stone debris are all one
// GPU world. Keys: R = rebuild, C = cinematic camera, T = slow motion, H = hide the text (for recording), Shift+click = a bigger charge.
async function main() {
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const engine = await Engine.create(canvas, { particleMaterial: 'mixed', maxParticles: 300_000 });
  const valley = canyon();
  engine.scene.add(valley);
  engine.useTerrain(valley);
  const world = engine.world;
  const physics = engine.enablePhysics();      // rigid bodies share the world: the crates below float on the water
  world.mixedScene = 'dam';
  // wooden crates on the reservoir: they float (buoyancy from the GPU water) and the flood carries them away when the dam goes
  const wood = proceduralMaterial(engine.device, 'wood', { color: 0xd9a066 });
  const crates: ReturnType<typeof physics.addMesh>[] = [];
  const dropCrates = () => {
    for (const b of crates) { physics.removeBody(b); if (b.mesh) engine.scene.remove(b.mesh); }
    crates.length = 0;
    for (let i = 0; i < 14; i++) {
      const m = new Mesh(boxGeometry(2, 2, 2), wood);
      m.position = [18 + (i % 7) * 15, 30 + (i % 3) * 3, 30 + Math.floor(i / 7) * 14];
      engine.scene.add(m);
      crates.push(physics.addMesh(m, { mass: 1.2, friction: 0.5, canSleep: false }));
    }
  };
  const build = () => {
    world.reset(280_000);
    dropCrates();
  };
  build();
  engine.renderer.shadowFocus = { center: [64, 8, 80], radius: 90 };

  const cam = engine.camera;
  cam.target = [64, 12, 70]; cam.distance = 125; cam.pitch = 0.3; cam.yaw = 0.35;
  let cinematic = false, slow = false, shift = false;
  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if (e.key === 'Shift') shift = true;
    if (k === 'r') { build(); engine.time = 0; }
    if (k === 'c') cinematic = !cinematic;
    if (k === 't') { slow = !slow; world.settings.timeScale = slow ? 0.35 : 1; world.settings.substeps = Math.max(world.settings.substeps, 8); }
    if (k === 'h') document.body.classList.toggle('clean');
  });
  window.addEventListener('keyup', (e) => { if (e.key === 'Shift') shift = false; });

  // click: aim at the first solid thing (the dam or a house) and detonate a little inside it
  cam.onClick = async (px, py) => {
    const { origin, dir } = cam.rayFromPixel(px, py);
    const hit = await world.pick(origin, dir);
    if (hit.kind !== 'particle') return;
    const r = shift ? 12 : 7;
    const bx = hit.point[0] + dir[0] * 2, by = hit.point[1] + dir[1] * 2, bz = hit.point[2] + dir[2] * 2;
    world.explode(bx, by, bz, r, shift ? 160 : 120);
    engine.effects.explosion([bx, by, bz], r * 0.9);
  };

  // cinematic: a slow drift from the valley up to the dam face
  engine.onFrame((_dt, t) => {
    if (!cinematic) return;
    cam.yaw = 0.35 + Math.sin(t * 0.15) * 0.55;
    cam.pitch = 0.22 + 0.1 * Math.sin(t * 0.1);
    cam.distance = 110 + 20 * Math.sin(t * 0.07);
  });

  engine.start();
  (window as unknown as { __started: boolean }).__started = true;
  (window as unknown as { __example: unknown }).__example = { engine, world, physics };
}

main().catch((e) => {
  document.getElementById('idev-loading')?.remove();
  const el = document.getElementById('err')!;
  el.style.display = 'grid';
  el.textContent = String(e?.message ?? e);
});
