import { Material } from '../render/material';
import { proceduralMaterial } from '../render/proceduralMaterials';

/** The surfaces a `buildBuilding` model is drawn with, one per batch (`wall`, `boards` (a barn's outside walls: vertical boards), `inner` (the inside of the walls and the ceiling), `floor`, `roof`, `trim`, `furniture`, `cloth`, `metal`, `books`, `glassDark`, `glassLit`) and the door leaves (`door`). `weather` adds stains, streaks, dirt and moss. */
export function buildingMaterials(device: GPUDevice, o: { weather?: boolean } = {}) {
  const d = device;
  const bm = {
    wall: proceduralMaterial(d, 'plaster', { color: 0xffffff }), inner: proceduralMaterial(d, 'limewash', { color: 0xffffff }), floor: proceduralMaterial(d, 'planks', { color: 0xffffff, tile: 4 }), roof: proceduralMaterial(d, 'tiles', { color: 0xffffff }),
    trim: new Material({ color: 0xffffff, roughness: 0.6 }), door: proceduralMaterial(d, 'timber', { color: 0xffffff, tile: 3.2, bump: 0.7, roughness: 0.72 }), boards: proceduralMaterial(d, 'timber', { color: 0xffffff, tile: 6, bump: 1.2, roughness: 0.85 }), furniture: proceduralMaterial(d, 'wood', { color: 0xffffff, tile: 3, bump: 0.8 }),
    cloth: proceduralMaterial(d, 'cloth', { color: 0xffffff, tile: 1.1, bump: 0.9 }), books: proceduralMaterial(d, 'leather', { color: 0xffffff, tile: 7, bump: 0.28 }), metal: new Material({ color: 0xffffff, roughness: 0.4, metalness: 0.6 }),
    glassDark: new Material({ color: 0x1d2a33, roughness: 0.05, metalness: 0.3, opacity: 0.6, transparent: true }),
    glassLit: new Material({ color: 0x3a3022, roughness: 0.1, metalness: 0, opacity: 0.85, transparent: true, emissive: 0xffc77a, emissiveIntensity: 0 }),
  };
  if (o.weather !== false) {
    bm.wall.weather = { strength: 0.9, scale: 7, dirt: 1.3 };
    bm.roof.weather = { strength: 0.7, scale: 5, moss: 0.5 };
    bm.trim.weather = { strength: 0.5, scale: 4, dirt: 1.0 };
    bm.door.weather = { strength: 0.5, scale: 3, dirt: 0.8 };
  }
  return bm;
}
