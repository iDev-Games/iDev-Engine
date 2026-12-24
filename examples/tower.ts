import { Engine, FpsController, PlayerCollider } from '../src/index';

// A hollow stone tower you can walk around and blow up, built with the public API only:
//   world.initEmptySolid()  prepare an empty destructible world
//   world.addBody()         add bonded voxels (integer cells)         -> the tower
//   world.pick() + explode  aim and detonate                          -> the destruction
//   world.promoteChunks()   turn pieces that break off into rigid bodies (they then tumble as solid chunks)
//   world.pushBrick()       free and fling the single brick you aim at
//   PlayerCollider          the player is stopped by walls and tall rubble and can climb low rubble
// Click the canvas to capture the mouse, WASD / Shift to walk and run, left-click to blast the tower, F to push one brick, R to add a fresh tower.
async function main() {
  const engine = await Engine.create(document.getElementById('c') as HTMLCanvasElement, { maxParticles: 120_000 });
  const world = engine.world;
  world.initEmptySolid(120_000);
  world.rigid.enabled = true;                  // initEmptySolid() switches chunk promotion off; this turns it back on

  const CX = 64, CZ = 64, SIZE = 15, WALL = 2, HEIGHT = 36;
  function addTower(): void {
    const xs: number[] = [], ys: number[] = [], zs: number[] = [];
    const x0 = CX - (SIZE >> 1), z0 = CZ - (SIZE >> 1);
    for (let y = 0; y < HEIGHT; y++) {
      for (let i = 0; i < SIZE; i++) {
        for (let k = 0; k < SIZE; k++) {
          const wall = i < WALL || k < WALL || i >= SIZE - WALL || k >= SIZE - WALL;
          const floor = y < 2 || y % 12 === 0;                                   // ground slab and a floor every 12 cells
          const window = y % 9 >= 4 && y % 9 <= 6 && ((i >= 6 && i <= 8) || (k >= 6 && k <= 8)) && y > 2;
          if ((wall && !window) || floor) { xs.push(x0 + i); ys.push(y); zs.push(z0 + k); }
        }
      }
    }
    // asleep = it stands still until something hits it
    world.addBody({ x: Int32Array.from(xs), y: Int32Array.from(ys), z: Int32Array.from(zs), count: xs.length }, { asleep: true });
  }
  addTower();

  // first person: PlayerCollider maps the solids around the player (walls block, low rubble can be climbed) and the controller asks it
  const pc = new PlayerCollider(world);
  const fps = new FpsController(engine.canvas, engine.camera, pc.collide);
  fps.input = engine.input;
  fps.ground = pc.ground;
  fps.x = CX; fps.z = CZ - 40; fps.yaw = 0;
  await pc.refresh(fps.x, fps.z);
  engine.renderer.shadowFocus = { center: [CX, 10, CZ], radius: 60 };
  engine.onFrame((dt) => { fps.update(dt); pc.update(fps.x, fps.z); });

  // left click: aim the crosshair ray at the first solid thing and detonate a little inside it
  fps.clicks.push(async () => {
    const { origin, dir } = fps.ray();
    const hit = await world.pick(origin, dir);
    if (hit.kind === 'none') return;
    world.explode(hit.point[0] + dir[0] * 1.5, hit.point[1] + dir[1] * 1.5, hit.point[2] + dir[2] * 1.5, 7, 120);
  });
  setInterval(() => void world.promoteChunks(), 400);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'r' || e.key === 'R') addTower();
    if (e.key === 'f' || e.key === 'F') { const { origin, dir } = fps.ray(); void world.pushBrick(origin, dir, 14); }   // free and fling ONE brick
  });

  engine.start();
  (window as unknown as { __started: boolean }).__started = true;
  (window as unknown as { __example: unknown }).__example = { engine, fps, pc, world };
}

main().catch((e) => {
  document.getElementById('idev-loading')?.remove();
  const el = document.getElementById('err')!;
  el.style.display = 'grid';
  el.textContent = String(e?.message ?? e);
});
