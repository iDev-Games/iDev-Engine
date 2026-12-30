import { Engine, FpsController, InstancedMesh, Material, boxGeometry, spawnAnimal } from '../src/index';

// The smallest real game: no particle world, walk (WASD + mouse) over a hill and pick up the glowing cubes while a deer grazes.
// Units: 1 unit = 0.5 m (a person's eye is 3.4 high). Y is up, yaw 0 looks along +Z. Colours are sRGB hex. docs/QUICKSTART.md walks through it.
async function main() {
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const engine = await Engine.create(canvas, { particles: false });        // meshes only: no particle fluid, a tiny stub world
  const terrain = engine.addTerrain({ size: 400, resolution: 401, height: 14 });             // a hill-and-valley heightfield; terrain.heightAt(x, z)

  // 40 cubes as ONE draw call; each cube has its own colour (setColorAt multiplies the material colour, so the material is white)
  const N = 40, cubes = new InstancedMesh(boxGeometry(2, 2, 2), new Material({ color: 0xffffff, emissive: 0x222222, roughness: 0.4 }), N);
  const spot: [number, number][] = [];
  for (let i = 0; i < N; i++) {
    const a = i * 2.4, r = 20 + i * 3, x = 200 + Math.cos(a) * r, z = 200 + Math.sin(a) * r;
    spot.push([x, z]);
    cubes.setTRSAt(i, [x, terrain.heightAt(x, z) + 1, z], [0, 0, 0, 1], [1, 1, 1]);
    cubes.setColorAt(i, [0xff5a3c, 0xffc83c, 0x5ad2ff, 0x9a6bff][i % 4]);
  }
  engine.scene.add(cubes);

  const deer = spawnAnimal('deer', 230, 215, { scene: engine.scene, seed: 3 });
  const env = { ground: (x: number, z: number) => terrain.heightAt(x, z), water: () => 0, threats: [] as { x: number; z: number; speed: number }[], hour: 12 };

  const fps = new FpsController(canvas, engine.camera, (x, z) => [x, z]);   // (the 3rd argument keeps you inside walls; none here)
  fps.ground = terrain.ground; fps.x = 200; fps.z = 200;
  fps.input = engine.input;                                                 // gamepad, touch, and `engine.autoplay` bots drive it too
  const score = engine.ui.text('Cubes: 0', { anchor: 'top-left' });
  let got = 0;

  engine.onFrame((dt) => {
    fps.update(dt);
    env.threats[0] = { x: fps.x, z: fps.z, speed: 0 };                      // the deer flees from you
    deer.update(dt, env);
    for (let i = 0; i < N; i++) {
      if (cubes.matrices[i * 32 + 13] < -1e8) continue;                      // already picked up
      if (Math.hypot(spot[i][0] - fps.x, spot[i][1] - fps.z) < 3) {
        cubes.setTRSAt(i, [0, -1e9, 0], [0, 0, 0, 1], [1, 1, 1]);            // hide it (move it away)
        score.set('Cubes: ' + ++got); engine.audio.click();
      }
    }
  });
  engine.start();
  (window as unknown as { __started: boolean }).__started = true;
  (window as unknown as { __example: unknown }).__example = { engine, fps, cubes, deer, terrain, pick: () => got };
}
main().catch((e) => { document.getElementById('err')!.textContent = String(e?.stack ?? e); });
