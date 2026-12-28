import { LowPoly, ringX } from './lowpoly';
import { plateRes, plateTexture, roundelTexture } from './decals';
import type { ModelDef, Vec3 } from './model';
import { PolyMesh } from './polymesh';
import { CAR_JOINTS, hatchbackCage } from './lowpolyCar';
import { bakeAO, shadeColors } from './bake';

/**
 * Lab: the hatchback's coarse body cage built with `PolyMesh` (Catmull-Clark with semi-sharp creases, region insets, tags) instead of the 4-point scheme of `lowPolyHatchback`.
 * One skin: the glass is a recessed region of it (tag 1), shut lines are recessed strips (tag 2). Wheels are subdivided lathes. No hinged panels.
 */
export function lowPolyCarLab(o: { levels?: number; crease?: number; paint?: number; ao?: boolean; aoRays?: number } = {}): ModelDef {
  const m = new LowPoly(CAR_JOINTS.map((j) => ({ ...j, offset: [...j.offset] as Vec3 })));
  // every PolyMesh part is STAGED first (the mirrored side is built for real, so both sides shade alike), then all of them are baked together for ambient occlusion and written out
  type Staged = { name: string; joint: string; verts: Vec3[]; faces: number[][]; opt: Record<string, unknown> };
  const staged: Staged[] = [];
  const stage = (name: string, joint: string, verts: Vec3[], faces: number[][], opt: Record<string, unknown>) => {
    const { mirrorTo, ...rest } = opt as { mirrorTo?: string } & Record<string, unknown>;
    staged.push({ name, joint, verts, faces, opt: rest });
    if (mirrorTo) staged.push({ name, joint: mirrorTo, verts: verts.map((v) => [-v[0], v[1], v[2]] as Vec3), faces: faces.map((f) => [...f].reverse()), opt: rest });
  };
  const NY = -0.13;                                                    // how far the nose is lowered (the Golf's bonnet drops into a low grille)
  const { rings, sharpAcross, sharpAlong } = hatchbackCage({ noseY: 0.155 + NY });
  // the cage heights come from piecewise linear tables, which leave faint bands in the shading on the bonnet and the tail: relax the upper body there (neighbouring rings, weighted by their spacing)
  const relax = (z0: number, z1: number, passes: number) => {
    for (let pass = 0; pass < passes; pass++) {
      const next = rings.map((r) => r.map((p) => [...p] as Vec3));
      for (let k = 1; k + 1 < rings.length; k++) {
        const z = rings[k][0][2];
        if (z > z0 || z < z1) continue;
        const za = rings[k - 1][0][2], zb = rings[k + 1][0][2], t = (z - zb) / (za - zb);
        for (let i = 6; i <= 18; i++) for (const c of [0, 1]) next[k][i][c] += 0.6 * (rings[k + 1][i][c] + (rings[k - 1][i][c] - rings[k + 1][i][c]) * t - rings[k][i][c]);
      }
      for (let k = 0; k < rings.length; k++) rings[k] = next[k];
    }
  };
  relax(3.9, 2.15, 4);
  relax(-2.6, -3.9, 3);
  const pm = PolyMesh.fromRings(rings), n = rings[0].length, c = o.crease ?? 2;
  const at = (k: number, i: number) => k * n + ((i % n) + n) % n;
  for (const i of sharpAcross) for (let k = 0; k + 1 < rings.length; k++) pm.setCrease(at(k, i), at(k + 1, i), c);
  for (const k of sharpAlong) for (let i = 0; i < n; i++) pm.setCrease(at(k, i), at(k, i + 1), c);
  const zs = rings.map((r) => r[0][2]), zMid = (k: number) => (zs[k] + zs[k + 1]) / 2;
  const K = rings.length - 1;
  // columns of the cage: the right half 0..12 climbs from the bottom to the roof (7 = belt line, 10 = roof rail), the left half wraps back down from 13
  const band = (z0: number, z1: number, cols: number[]) => { const out: number[] = []; for (let k = 0; k < K; k++) if (zMid(k) <= z0 && zMid(k) >= z1) for (const col of cols) out.push(k * n + col); return out; };
  // glass: side windows (one region per side), windscreen and rear window over the roof columns; frames are left round each
  pm.insetRegion(band(1.5, -3.5, [7, 8, 9]), 0.09, { lift: -0.03, crease: 2, tag: 1, ringTag: 0 });
  pm.insetRegion(band(1.5, -3.5, [14, 15, 16]), 0.09, { lift: -0.03, crease: 2, tag: 1, ringTag: 0 });
  pm.insetRegion(band(2.0, -0.4, [10, 11, 12, 13]), 0.1, { lift: -0.025, crease: 2, tag: 1, ringTag: 0 });
  pm.insetRegion(band(-2.55, -3.8, [10, 11, 12, 13]), 0.1, { lift: -0.025, crease: 2, tag: 1, ringTag: 0 });
  // shut lines: the gap between the front and rear door, a thin recessed strip from the sill to the roof rail on each side
  for (const cols of [[4, 5, 6, 7, 8, 9], [14, 15, 16, 17, 18, 19]]) pm.insetRegion(band(-0.5, -0.65, cols), 0.01, { lift: -0.03, crease: 2, tag: 2, ringTag: 2 });
  pm.subdivide(o.levels ?? 2);
  // wheel wells: a cylinder per wheel is SUBTRACTED from the finished body (a late boolean, local to the arch), and the cut walls (tag 6) become the dark inner arch
  let car = pm;
  for (const cz of [2.56, -2.78]) for (const side of [1, -1]) {
    const cyl = PolyMesh.lathe([[0.84, 1.2], [0.84, 2.6]], { segments: 28 }).warp((q) => [side * q[1], 0.66 + q[0], cz + q[2]] as Vec3);
    car = car.boolean(cyl.orient(), 'subtract', { cutTag: 6 });
  }
  const paint = car.part(0), glass = car.part(1), dark = car.part(2), wells = car.part(6);
  const P = { color: o.paint ?? 0x1b3a6e, metal: 0.3, rough: 0.28, smooth: true, creaseAngle: 40 };
  stage('body', 'root', paint.verts, paint.faces, P);
  stage('glass.windows', 'root', glass.verts, glass.faces, { color: 0x151b21, rough: 0.08, metal: 0.4, pattern: 'glass', smooth: true, creaseAngle: 40 });
  stage('dark.wheelWells', 'root', wells.verts, wells.faces, { color: 0x0e0e10, rough: 0.9, smooth: false });
  stage('dark.shutLines', 'root', dark.verts, dark.faces, { color: 0x0e0f12, rough: 0.6, smooth: false });

  // mirrors and door handles: small soft-edged blocks (the same subdivision as the body)
  const sideX = (z: number, col: number) => rings[zs.reduce((b, v, i) => (Math.abs(v - z) < Math.abs(zs[b] - z) ? i : b), 0)][col][0];
  const mir = PolyMesh.roundedBox([0.16, 0.11, 0.12], [sideX(1.3, 7) + 0.11, 2.3, 1.34], { levels: 2 });
  stage('mirror', 'root', mir.verts, mir.faces, { ...P, mirrorTo: 'root' });
  const stalk = PolyMesh.roundedBox([0.14, 0.03, 0.06], [sideX(1.3, 7) + 0.02, 2.2, 1.36], { levels: 2 });
  stage('dark.mirrorStalk', 'root', stalk.verts, stalk.faces, { color: 0x202024, mirrorTo: 'root' });
  for (const hz of [-0.2, -2.0]) {
    const h = PolyMesh.roundedBox([0.03, 0.045, 0.2], [sideX(hz, 6) + 0.012, 2.02, hz], { levels: 2 });
    stage('chrome.handle', 'root', h.verts, h.faces, { color: 0xc4c9ce, metal: 1, rough: 0.2, smooth: true, mirrorTo: 'root' });
  }

  // ---- front: headlamps (housing, lens, projector), a thin grille with chrome bars and the badge, a wide lower intake with fog lamps and the plate
  const ZF = 4.2, ZR = -4.2, both = { mirrorTo: 'root' as const };
  const add = (name: string, pm2: PolyMesh, opt: Record<string, unknown>) => { const d = pm2.toMesh(); stage(name, 'root', d.verts, d.faces, opt); };
  const disc = (cx: number, cy: number, rx: number, ry: number, k = 14): [number, number][] => Array.from({ length: k }, (_, i) => [cx + rx * Math.cos((i / k) * 6.2832), cy + ry * Math.sin((i / k) * 6.2832)] as [number, number]);
  const shrink = (pts: [number, number][], k: number): [number, number][] => { const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length, cy = pts.reduce((a, p) => a + p[1], 0) / pts.length; return pts.map(([x, y]) => [cx + (x - cx) * k, cy + (y - cy) * k]); };
  const SM = { smooth: true, creaseAngle: 50 };
  const lampOutline: [number, number][] = ([[0.7, 1.16], [0.8, 1.32], [1.05, 1.44], [1.32, 1.47], [1.44, 1.38], [1.42, 1.2], [1.2, 1.1], [0.95, 1.1]] as [number, number][]).map(([x, y]) => [x, y + NY] as [number, number]);
  add('dark.headlampHousing', PolyMesh.prism(lampOutline, ZF - 0.004, 0.05, { bevel: 0.012, segments: 2 }), { color: 0x16181b, rough: 0.5, ...SM, ...both });
  add('light.headlampLens', PolyMesh.prism(shrink(lampOutline, 0.86), ZF + 0.02, 0.045, { bevel: 0.012, segments: 2 }), { color: 0x7f8a94, metal: 0.65, rough: 0.08, ...SM, ...both });
  add('dark.headlampProjector', PolyMesh.prism(disc(1.0, 1.28 + NY, 0.065, 0.065), ZF + 0.06, 0.025, { bevel: 0.006, segments: 1 }), { color: 0x3a4047, metal: 0.9, rough: 0.2, ...SM, ...both });
  add('light.indicator', PolyMesh.prism([[1.22, 1.13 + NY], [1.38, 1.18 + NY], [1.4, 1.26 + NY], [1.26, 1.2 + NY]], ZF + 0.062, 0.015, { bevel: 0.006, segments: 1 }), { color: 0xe9a21b, metal: 0.2, rough: 0.2, ...both });
  add('dark.grille', PolyMesh.prism([[-0.66, 1.16 + NY], [0.66, 1.16 + NY], [0.7, 1.32 + NY], [-0.7, 1.32 + NY]], ZF - 0.004, 0.035, { bevel: 0.012, segments: 2 }), { color: 0x15171a, rough: 0.55, ...SM });
  for (const y of [1.2 + NY, 1.28 + NY]) add('chrome.grilleBar', PolyMesh.roundedBox([1.28, 0.022, 0.03], [0, y, ZF + 0.04], { levels: 1 }), { color: 0xc4c9ce, metal: 1, rough: 0.2, ...SM });
  m.decal('decal.badgeFront', 'root', { quad: [[-0.12, 1.2 + NY, ZF + 0.058], [0.12, 1.2 + NY, ZF + 0.058], [0.12, 1.4 + NY, ZF + 0.058], [-0.12, 1.4 + NY, ZF + 0.058]], facing: [0, 0, 1] }, roundelTexture(1), { color: 0xffffff, metal: 0.8, rough: 0.2, res: [16, 16], lift: 0.006 });
  add('dark.intake', PolyMesh.prism([[-1.12, 0.52], [1.12, 0.52], [1.2, 0.78], [-1.2, 0.78]], ZF - 0.004, 0.035, { bevel: 0.012, segments: 2 }), { color: 0x131417, rough: 0.6, ...SM });
  for (let i = 0; i < 4; i++) add('dark.intakeSlat', PolyMesh.roundedBox([2.0, 0.018, 0.03], [0, 0.56 + i * 0.055, ZF + 0.04], { levels: 1 }), { color: 0x2a2c31, rough: 0.5, ...SM });
  add('dark.fogHousing', PolyMesh.prism(disc(1.18, 0.64, 0.1, 0.085), ZF + 0.03, 0.03, { bevel: 0.012, segments: 2 }), { color: 0x0b0b0d, rough: 0.5, ...SM, ...both });
  add('light.fogLens', PolyMesh.prism(disc(1.18, 0.64, 0.065, 0.055), ZF + 0.062, 0.02, { bevel: 0.008, segments: 2 }), { color: 0xd8dde2, metal: 0.6, rough: 0.08, ...SM, ...both });
  m.decal('decal.plateFront', 'root', { quad: [[-0.45, 0.58, ZF + 0.066], [0.45, 0.58, ZF + 0.066], [0.45, 0.74, ZF + 0.066], [-0.45, 0.74, ZF + 0.066]], facing: [0, 0, 1] }, plateTexture('IDEV 26'), { color: 0xffffff, rough: 0.5, res: plateRes('IDEV 26'), lift: 0.004 });

  // ---- rear: tail lamps, a plate, a dark diffuser, the badge and an exhaust tip
  const tailOutline: [number, number][] = [[0.74, 1.34], [0.8, 1.74], [1.2, 1.78], [1.52, 1.72], [1.54, 1.4], [1.2, 1.3]];
  add('dark.tailHousing', PolyMesh.prism(tailOutline, ZR + 0.004, -0.05, { bevel: 0.012, segments: 2 }), { color: 0x16181b, rough: 0.5, ...SM, ...both });
  add('light.tailLens', PolyMesh.prism(shrink(tailOutline, 0.88), ZR - 0.02, -0.04, { bevel: 0.012, segments: 2 }), { color: 0x9a1418, metal: 0.3, rough: 0.1, ...SM, ...both });
  add('light.tailAmber', PolyMesh.prism([[0.86, 1.36], [1.4, 1.38], [1.4, 1.46], [0.86, 1.45]], ZR - 0.058, -0.012, { bevel: 0.006, segments: 1 }), { color: 0xc8731a, metal: 0.2, rough: 0.15, ...both });
  add('dark.rearDiffuser', PolyMesh.prism([[-1.4, 0.7], [1.4, 0.7], [1.45, 0.96], [-1.45, 0.96]], ZR + 0.004, -0.04, { bevel: 0.012, segments: 2 }), { color: 0x131417, rough: 0.7, ...SM });
  m.decal('decal.plateRear', 'root', { quad: [[0.5, 1.02, ZR - 0.01], [-0.5, 1.02, ZR - 0.01], [-0.5, 1.22, ZR - 0.01], [0.5, 1.22, ZR - 0.01]], facing: [0, 0, -1] }, plateTexture('IDEV 26'), { color: 0xffffff, rough: 0.5, res: plateRes('IDEV 26'), lift: 0.004 });
  m.decal('decal.badgeRear', 'root', { quad: [[0.12, 1.5, ZR - 0.01], [-0.12, 1.5, ZR - 0.01], [-0.12, 1.7, ZR - 0.01], [0.12, 1.7, ZR - 0.01]], facing: [0, 0, -1] }, roundelTexture(1), { color: 0xffffff, metal: 0.8, rough: 0.2, res: [16, 16], lift: 0.006 });
  add('chrome.exhaust', PolyMesh.prism(disc(0.62, 0.8, 0.07, 0.05, 12), ZR - 0.01, -0.05, { bevel: 0.006, segments: 1 }), { color: 0xaeb4ba, metal: 1, rough: 0.25, ...SM, ...both });

  // wheels (right side, mirrored): a sidewall with rounded shoulders, a dished rim, hub and cap
  const WHEEL_R = 0.66, TRACK = 1.58;
  for (const [joint, mirror, cz] of [['wheelFR', 'wheelFL', 2.56], ['wheelRR', 'wheelRL', -2.78]] as [string, string, number][]) {
    const cx = TRACK, cy = WHEEL_R;
    const tyreP: [number, number][] = [[-0.17, 0.46], [-0.2, 0.52], [-0.19, 0.6], [-0.14, 0.655], [0.0, 0.672], [0.14, 0.655], [0.19, 0.6], [0.2, 0.52], [0.17, 0.46]];
    const tyre = PolyMesh.fromRings(tyreP.map(([dx, r]) => ringX(cx + dx, cy, cz, r, 28)));
    tyre.creaseWhere(() => false);
    for (const k of [0, tyreP.length - 1]) for (let i = 0; i < 28; i++) tyre.setCrease(k * 28 + i, k * 28 + ((i + 1) % 28), 2);
    tyre.subdivide(1);
    stage('tyre', joint, tyre.verts, tyre.faces, { color: 0x141416, rough: 0.9, smooth: true, creaseAngle: 60, mirrorTo: mirror });
    m.rings('dark.hub', joint, [0.1, 0.15].map((dx) => ringX(cx + dx, cy, cz, 0.41, 16)), { color: 0x25262a, rough: 0.6, mirrorTo: mirror });
    const spokes = Array.from({ length: 20 }, (_, i) => [0.47, 0.47, 0.2, 0.2][i % 4]);
    m.rings('rim', joint, [0.16, 0.215].map((dx) => ringX(cx + dx, cy, cz, spokes)), { color: 0xc9ced3, metal: 0.9, rough: 0.3, mirrorTo: mirror });
    m.rings('chrome.cap', joint, [0.215, 0.23].map((dx) => ringX(cx + dx, cy, cz, 0.09, 10)), { color: 0xe3e6e9, metal: 1, rough: 0.2, mirrorTo: mirror });
  }
  // bake: ambient occlusion from the whole car into the vertex colours of every painted part (glass keeps its own look)
  const ao = o.ao === false ? null : bakeAO(staged.map((q) => ({ verts: q.verts, faces: q.faces })), { rays: o.aoRays ?? 24, distance: 1.0, bias: 0.02 });
  staged.forEach((q, i) => {
    const colours = ao && q.opt.pattern !== 'glass' && typeof q.opt.color === 'number' ? shadeColors(q.opt.color as number, ao[i], q.name === 'body' ? 0.8 : q.name.startsWith('light.') ? 0.15 : 0.5) : undefined;
    m.mesh(q.name, q.joint, q.verts, q.faces, q.opt as never, colours);
  });
  return { name: 'lowPolyCarLab', joints: m.joints, parts: m.parts };
}
