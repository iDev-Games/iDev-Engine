import { Engine, Geometry, Group, Material, Mesh, UNITS, geometryFromModel, proceduralMaterial, type SurfaceKind } from '../src/index';
import { HUMAN_BONES, legionaryParts, sculpt } from '../src/modeling/legionarySdf';

// A modelling experiment: the legionary built from primitives joined rigidly (left) next to the same soldier SCULPTED with distance fields
// (right): one blended body, a tunic that is a shell around it, stacked plate armour, a helmet. Orbit with the mouse.
async function main() {
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const engine = await Engine.create(canvas);
  engine.camera.target = [0, 1.9, 0]; engine.camera.distance = 9; engine.camera.pitch = 0.12; engine.camera.yaw = 0.1;

  const unit = UNITS.find((u) => u.id === 'legionary')!;
  const old = new Mesh(geometryFromModel(unit.model), new Material({ color: 0xffffff, roughness: 0.7 }));
  old.position = [-1.3, 0, 0];
  engine.scene.add(old);

  const t0 = performance.now();
  const m = sculpt(legionaryParts(), HUMAN_BONES, { min: [-1.1, -0.05, -0.55], max: [0.85, 4.0, 0.5], cell: 0.028 });
  const ms = performance.now() - t0;
  // one mesh per part, each with a procedural material (the vertex colours carry the hue, the material the surface: weave, grain, brushed steel)
  const KIND: Record<string, SurfaceKind> = { skin: 'skin', tunic: 'cloth', armour: 'steel', belt: 'leather', helmet: 'steel', cape: 'cloth', socks: 'cloth', sandals: 'leather', shield: 'wood', shieldRim: 'gold', brass: 'gold' };
  const fresh = new Group();
  for (const g of m.groups) {
    const geo = new Geometry({ positions: m.positions, normals: m.normals, colors: m.colors, indices: g.indices });
    const mat = proceduralMaterial(engine.device, KIND[g.name] ?? 'plaster', { color: 0xffffff, roughness: g.name === 'armour' || g.name === 'helmet' ? 0.9 : undefined });
    fresh.add(new Mesh(geo, mat));
  }
  fresh.position = [1.3, 0, 0];
  engine.scene.add(fresh);
  void Material;
  console.log(`sculpted legionary: ${m.positions.length / 3} vertices, ${m.indices.length / 3} triangles, meshed in ${ms.toFixed(0)} ms`);

  engine.start();
  (window as unknown as { __started: boolean }).__started = true;
  (window as unknown as { __example: unknown }).__example = { engine, old, fresh, stats: { vertices: m.positions.length / 3, triangles: m.indices.length / 3, ms } };
}
main().catch((e) => { document.getElementById('idev-loading')?.remove(); const el = document.getElementById('err')!; el.style.display = 'grid'; el.textContent = String(e?.message ?? e); });
