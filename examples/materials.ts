import { Engine, Material, Mesh, boxGeometry, proceduralMaterial, sphereGeometry, torusGeometry, type SurfaceKind } from '../src/index';

// The procedural material library: every surface below is generated from noise in code (albedo pattern, normal map, roughness, metalness,
// ambient occlusion) and mapped by position (triplanar, attached to the object), so it needs no image files and no UVs. A sphere, a block and a torus per kind.
const KINDS: SurfaceKind[] = ['cloth', 'leather', 'steel', 'gold', 'rust', 'rubber', 'stone', 'brick', 'wood', 'bark', 'skin', 'sand', 'plaster', 'paint', 'leaf', 'tiles', 'planks', 'limewash', 'timber', 'concrete'];

async function main() {
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const engine = await Engine.create(canvas);
  const cols = 5, gap = 3.6;
  KINDS.forEach((kind, i) => {
    const x = (i % cols - (cols - 1) / 2) * gap, z = Math.floor(i / cols) * -3.6 + 1.8;
    const mat = proceduralMaterial(engine.device, kind);
    const ball = new Mesh(sphereGeometry(1.0, 48, 32), mat); ball.position = [x, 1.0, z];
    const block = new Mesh(boxGeometry(0.9, 0.9, 0.9), mat); block.position = [x - 0.45, 0.45, z + 1.45]; block.quaternion = [0, 0.26, 0, 0.966];
    const ring = new Mesh(torusGeometry(0.34, 0.13, 20, 40), mat); ring.position = [x + 0.65, 0.17, z + 1.4]; ring.quaternion = [0.7071, 0, 0, 0.7071];
    engine.scene.add(ball, block, ring);
    engine.ui.label([x, 2.4, z], kind, { size: 14 });
  });
  engine.camera.target = [0, 1.0, -5.2]; engine.camera.distance = 18; engine.camera.pitch = 0.5; engine.camera.yaw = 0;
  void Material;
  engine.start();
  (window as unknown as { __started: boolean }).__started = true;
  (window as unknown as { __example: unknown }).__example = { engine };
}
main().catch((e) => { document.getElementById('idev-loading')?.remove(); const el = document.getElementById('err')!; el.style.display = 'grid'; el.textContent = String(e?.message ?? e); });
