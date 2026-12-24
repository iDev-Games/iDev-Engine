// TEST FIXTURE (not a public example any more: the world example, examples/world.ts, replaced it): a 256-cell terrain with a marching legion, a voxel tower, first person and the raise / dig click tools.
// The smoke tests 'terrain: ...', 'example: terrain' and 'first person' run against this page.
import { Engine, FlowField, proceduralMaterial, FpsController, Mesh, STATE, boxGeometry, cylinderGeometry, sphereGeometry } from '../../src/index';

// Heightfield terrain: generated in code, lit and shadowed like every other mesh, editable at runtime, and queryable for gameplay.
// Click = raise a hill, Shift+click = dig a crater (the picking ray hits the terrain mesh). Press F to walk on it in first person.
async function main() {
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const engine = await Engine.create(canvas);
  const terrain = engine.addTerrain({ size: 256, height: 34, seed: 7, ridge: 0.45, origin: [0, 0] });

  // place things ON the ground with heightAt / normalAt: trees (cone + trunk) scattered over the gentle slopes
  const trunk = proceduralMaterial(engine.device, 'bark', { color: 0x8a6a4a });
  const leaves = proceduralMaterial(engine.device, 'leaf', { color: 0x4a8a34, tile: 1.1 });
  let seed = 11;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 260; i++) {
    const x = 20 + rnd() * 216, z = 20 + rnd() * 216, y = terrain.heightAt(x, z), n = terrain.normalAt(x, z);
    if (n[1] < 0.93 || y > 24) continue;
    const s = 0.8 + rnd() * 0.9;
    const t = new Mesh(cylinderGeometry(0.35 * s, 0.45 * s, 3 * s, 8), trunk); t.position = [x, y + 1.5 * s, z];
    const c = new Mesh(sphereGeometry(1.7 * s, 12, 8), leaves); c.position = [x, y + 4.2 * s, z]; c.scale = [1, 1.35, 1];
    engine.scene.add(t, c);
  }
  // a flat building pad: terrain.flatten, then a house on it
  const px = 128, pz = 128;
  terrain.flatten(px, pz, 14, terrain.heightAt(px, pz), 1);
  terrain.refresh();
  // paint the ground: a winding road up to the pad, a muddy yard around it and a pale field (terrain.paint / paintPath, then refresh)
  terrain.paintPath([[30, 236], [70, 200], [96, 176], [118, 150], [px, pz]], 5, 'road');
  terrain.paint(px, pz, 15, 'mud', 0.8, 0.3);
  for (let i = 0; i < 6; i++) terrain.paint(190 + (i % 3) * 8, 70 + Math.floor(i / 3) * 9, 8, 'field', 0.9, 0.7);
  terrain.refresh();
  const padY = terrain.heightAt(px, pz);
  const house = new Mesh(boxGeometry(8, 5, 6), proceduralMaterial(engine.device, 'plaster', { color: 0xd9ccb0 }));
  house.position = [px, padY + 2.5, pz];
  engine.scene.add(house);

  // a legion that marches ACROSS the hills: crowds and their GPU ragdolls stand on the terrain (press B to blast them)
  const legion = await engine.addCrowd('legionary', 400);
  legion.spawn(Array.from({ length: 160 }, (_, i) => ({ x: 30 + (i % 16) * 3, z: 24 + Math.floor(i / 16) * 3, heading: 0, team: 0, state: STATE.march, tx: 40 + (i % 16) * 3, tz: 215 })));
  // navigation: the legion follows a flow field that avoids steep slopes and the house, and is solved again whenever you reshape the ground
  const nav = new FlowField({ origin: [0, 0], size: 256, cell: 2 });
  const goals: [number, number][] = Array.from({ length: 17 }, (_, i) => [40 + i * 3, 215]);
  const solveNav = () => { nav.clearBlocked().blockFromTerrain(terrain, 0.8).blockCircle(px, pz, 8).setGoals(goals); nav.solve(); };
  solveNav();
  legion.setFlowField(nav);
  terrain.onChange(solveNav);
  window.addEventListener('keydown', (e) => { if (e.key === 'b' || e.key === 'B') legion.blast([60, terrain.heightAt(60, 120), 120], 40); });

  // a voxel tower on the building pad: it collides with the terrain (GPU solids use the heights too). Press X to blast it.
  const vox = { x: [] as number[], y: [] as number[], z: [] as number[] };
  for (let y = 0; y < 14; y++) for (let x = 0; x < 5; x++) for (let z = 0; z < 5; z++) { vox.x.push(px + 12 + x); vox.y.push(Math.round(padY) + y); vox.z.push(pz + 20 + z); }
  engine.world.addBody({ x: Int32Array.from(vox.x), y: Int32Array.from(vox.y), z: Int32Array.from(vox.z), count: vox.x.length }, { asleep: true });
  window.addEventListener('keydown', (e) => { if (e.key === 'x' || e.key === 'X') engine.world.explode(px + 14.5, Math.round(padY) + 3, pz + 22.5, 12, 110); });

  engine.camera.target = [128, 12, 128];
  engine.camera.distance = 160;
  engine.camera.pitch = 0.42;

  // editing: raise / dig where the ray hits the terrain
  let shift = false;
  window.addEventListener('keydown', (e) => { if (e.key === 'Shift') shift = true; });
  window.addEventListener('keyup', (e) => { if (e.key === 'Shift') shift = false; });
  engine.camera.onClick = (px2, py2) => {
    const hit = engine.pickMesh(px2, py2);
    if (!hit || !hit.mesh.name.startsWith('terrain')) return;
    terrain.raise(hit.point[0], hit.point[2], 9, shift ? -5 : 5);
    terrain.refresh();
  };

  // first person on the terrain (press F): fps.ground follows the hills. The controller starts disabled so clicks edit the terrain;
  // F hands it the camera (WASD, Shift run, Space jump, C crouch), Esc or F again gives it back.
  const fps = new FpsController(canvas, engine.camera, (x, z) => [x, z], { enabled: false });
  fps.input = engine.input;                       // gamepad and on-screen touch controls drive the walk as well
  fps.ground = terrain.ground;
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'f' && e.key !== 'F') return;
    if (fps.enabled) { fps.disable(); return; }
    fps.x = engine.camera.target[0]; fps.z = engine.camera.target[2];
    fps.yaw = engine.camera.yaw + Math.PI;            // keep looking the way the orbit camera was
    fps.pitch = 0;
    fps.enable();
    void canvas.requestPointerLock();
  });
  document.addEventListener('pointerlockchange', () => { if (!document.pointerLockElement && fps.enabled) fps.disable(); });
  engine.onFrame((dt) => fps.update(dt));

  engine.start();
  (window as unknown as { __started: boolean }).__started = true;
  (window as unknown as { __example: unknown }).__example = { engine, terrain, fps, legion };
}

main().catch((e) => {
  document.getElementById('idev-loading')?.remove();
  const el = document.getElementById('err')!;
  el.style.display = 'grid';
  el.textContent = String(e?.message ?? e);
});
