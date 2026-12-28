import { LowPoly, ringZ } from './lowpoly';
import type { JointDef, ModelDef, Vec3 } from './model';
import { PolyMesh } from './polymesh';
import { ModelStage } from './stage';
import { plateRes, plateTexture } from './decals';

/**
 * A Defender-style 4x4 (Series II) in off-road expedition trim, high poly, modelled from `tools/fixtures/discovery-ref.png` (side, front, rear, top and three-quarter views): a stepped, boxy
 * body made as ONE subdivided cage (windows and shut lines are inset regions of the same skin, the wheel wells are boolean cuts), flared arches, a winch bumper with a bull bar, 33 inch mud tyres
 * with real tread blocks and steel wheels with beadlock bolts, a roof rack with a spare, jerry cans and recovery boards, a snorkel and a rear spare. Real scale: 1 cell = 0.5 m, tyres 0.84 m.
 *
 * Every number comes from a pixel of the reference sheet through three conversions: `Z(px)` along the car (side view, front = +z, 0 halfway between the axles), `Y(py)` up from the ground and `X(px)`
 * across (front view, 0 on the centre line). To change a part, move its pixels and compare again. Part names start with the material they want (glass, tyre, rim, chrome, dark, light, decal;
 * anything else is paint). Joints: `root` and the four wheels (`wheelFR/FL/RR/RL`) so a `Vehicle` can drive it (`DEFENDER_VEHICLE`). @experimental
 */
const K = 0.018;                                      // cells per reference pixel (the tyres are 93 px = 0.84 m)
const Z = (px: number) => (px - 377) * K, Y = (py: number) => (345 - py) * K, X = (px: number) => (px - 828) * K;
const TS = 1.1;                                       // the tyres, wheels and arches are drawn 10% bigger than the sheet
const WHEEL_R = 47 * K * TS, TRACK = 103 * K, AXLES = [Z(527), Z(227)], ARCH_PX = 76 * TS, ARCH_R = ARCH_PX * K;
export const DEFENDER_JOINTS: JointDef[] = [
  { name: 'root', offset: [0, 0, 0] },
  { name: 'wheelFR', parent: 'root', offset: [TRACK, WHEEL_R, AXLES[0]] },
  { name: 'wheelFL', parent: 'root', offset: [-TRACK, WHEEL_R, AXLES[0]] },
  { name: 'wheelRR', parent: 'root', offset: [TRACK, WHEEL_R, AXLES[1]] },
  { name: 'wheelRL', parent: 'root', offset: [-TRACK, WHEEL_R, AXLES[1]] },
];
/** What a `Vehicle` needs to drive this model (see `DEFENDER_VEHICLE`). */
export const DEFENDER_VEHICLE = { origin: [0, WHEEL_R, 0] as Vec3, chassisHalf: [1.7, 0.6, 4.4] as Vec3, rideHeight: 0.02, steerSpeed: 20, steerPower: 2, antiRoll: 2, cabin: { half: [1.5, 0.7, 2.9] as Vec3, offset: [0, 1.5, -0.8] as Vec3 }, wheelRadius: WHEEL_R, track: TRACK, axleZ: AXLES[0], mass: 55 };

/** Linear interpolation in a list of [x, value] pairs sorted by rising x. */
function tab(pts: [number, number][], x: number): number {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 0; i + 1 < pts.length; i++) if (x <= pts[i + 1][0]) { const u = (x - pts[i][0]) / (pts[i + 1][0] - pts[i][0]); return pts[i][1] + (pts[i + 1][1] - pts[i][1]) * u; }
  return pts[pts.length - 1][1];
}
const smooth = (a: number, b: number, v: number) => { const t = Math.max(0, Math.min(1, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

// ---- the profile tables, in reference pixels of the side view (px along the car, py down from the top of the picture)
const UNDER = [[113, 272], [130, 270], [150, 282], [160, 288], [465, 288], [475, 285], [560, 280], [590, 279], [624, 280]] as [number, number][];
const BELT = [[113, 192], [135, 190], [443, 187], [470, 186], [530, 190], [580, 197], [605, 203], [624, 207]] as [number, number][];
const HALF = [[113, 92], [117, 97], [125, 100], [600, 100], [614, 99], [624, 94]] as [number, number][];     // half width of the body in px
const ROOF_REAR = [[113, 126], [118, 119], [128, 115], [135, 114]] as [number, number][];
const WS: [number, number][] = [[0, 1], [0.25, 0.8], [0.5, 0.54], [0.75, 0.26], [1, 0]];                // the windscreen: fraction of the greenhouse height along its length (390 .. 443 px)
const ROOF_PY = 114;

/** Height of the top of an arch at px (0 where there is none): a circle round each axle. */
function archY(px: number): number {
  let a = 0;
  for (const c of [527, 227]) { const d = Math.abs(px - c); if (d < ARCH_PX) a = Math.max(a, WHEEL_R + Math.sqrt(ARCH_PX * ARCH_PX - d * d) * K); }
  return a;
}
function station(px: number) {
  const belt = Y(tab(BELT, px)), yb = Y(tab(UNDER, px)), w = tab(HALF, px) * K;
  let roof = Y(ROOF_PY);
  if (px < 135) roof = Y(tab(ROOF_REAR, px));
  let h = Math.max(0, roof - belt);
  if (px > 390) { const t = Math.min(1, (px - 390) / 53); h = Math.max(0, roof - belt) * tab(WS, t); }
  return { belt, yb, w, h };
}
/** The cross section at px: 13 points of the right half (bottom centre to top centre), mirrored to 24 by ringZ. */
function bodyRing(px: number): Vec3[] {
  const { belt, yb, w, h } = station(px), A = archY(px), door = Math.max(Y(276), A + 0.005), crown = h < 0.05 ? 0.06 : 0.02;
  const xf = [0, 0.8, 0.82, 0.97, 1, 1, 1, 0.99, 0.965, 0.945, 0.91, 0.6, 0];
  const ys = [yb, yb, Math.max(yb + 0.02, A), Math.max(yb + 0.1, A), Math.max(door, A + 0.005), belt - 0.5 * (belt - door), belt - 0.2 * (belt - door), belt - 0.02, belt + 0.2 * h + 0.5 * crown, belt + 0.55 * h + 0.8 * crown, belt + 0.94 * h + crown, belt + h + crown, belt + 1.0 * h + 1.2 * crown];
  for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i], ys[i - 1] + 0.004);
  return ringZ(Z(px), xf.map((f, i) => [f * w, ys[i]] as [number, number]));
}
const r1 = (v: number) => Math.round(v * 10) / 10;
const ARCH_STATIONS = [527, 227].flatMap((c) => [0, 30, 60, 90, 120, 150, 180].map((a) => r1(c + ARCH_PX * Math.cos((a * Math.PI) / 180))));
const STATIONS = [...new Set([624, 622, 618, 612, 443, 430, 420, 410, 404, 390, 375, 330, 327, 322, 240, 238, 219, 205, 145, 142, 135, 128, 124, 118, 116, 113, ...ARCH_STATIONS])].sort((a, b) => b - a);

export function lowPolyDefender(o: { paint?: number; ao?: boolean; aoRays?: number; wear?: boolean; /** Subdivision levels of the body (default 1: about 45k triangles in all; 2: the smoother, four times heavier body, about 120k). */ levels?: number; /** Segments round each tyre (default 72). */ tyreSegments?: number } = {}): ModelDef {
  const LEVELS = o.levels ?? 1, TYRE_SEG = o.tyreSegments ?? 72;
  const m = new LowPoly(DEFENDER_JOINTS.map((j) => ({ ...j, offset: [...j.offset] as Vec3 })));
  const stage = new ModelStage(m);
  const SM = { smooth: true, creaseAngle: 40 };
  const PAINT = o.paint ?? 0x5b5f46;
  const paintOpt = { color: PAINT, metal: 0.25, rough: 0.5, ...SM };
  const BLACK = { color: 0x151618, rough: 0.7, ...SM }, STEELBLK = { color: 0x1c1d20, rough: 0.55, metal: 0.4, ...SM };
  const bevelled = (b: PolyMesh, r: number, seg: number): PolyMesh => { b.bevel(r, { segments: seg, angle: 30 }); return b; };
  const alongX = (pm: PolyMesh, x0: number, y0: number, z0: number): PolyMesh => pm.warp((q) => [x0 + q[1], y0 + q[0], z0 + q[2]] as Vec3).orient();
  const disc = (cx: number, cy: number, rx: number, ry: number, k = 16): [number, number][] => Array.from({ length: k }, (_, i) => [cx + rx * Math.cos((i / k) * Math.PI * 2), cy + ry * Math.sin((i / k) * Math.PI * 2)] as [number, number]);

  // ================================================================ THE BODY: one cage, creases, windows and shut lines as inset regions, wheel wells cut late
  const rings = STATIONS.map((px) => bodyRing(px));
  const pm = PolyMesh.fromRings(rings), n = rings[0].length;
  const at = (k: number, i: number) => k * n + ((i % n) + n) % n;
  const sharpAcross = [2, 3, 4, 7, 10, 11, 13, 14, 17, 20, 21, 22], sharpAlong = [0, STATIONS.length - 1];
  const idxOf = (px: number) => STATIONS.indexOf(px);
  for (const cpx of [527, 227]) for (const e of [r1(cpx + ARCH_PX), r1(cpx - ARCH_PX)]) { const i = idxOf(e); if (i >= 0) sharpAlong.push(i, i + (e > cpx ? 1 : -1)); }
  for (const i of sharpAcross) for (let k = 0; k + 1 < rings.length; k++) pm.setCrease(at(k, i), at(k + 1, i), 2);
  for (const k of sharpAlong) for (let i = 0; i < n; i++) pm.setCrease(at(k, i), at(k, i + 1), 2);
  const K1 = rings.length - 1, pxs = STATIONS;
  const band = (hi: number, lo: number, cols: number[]) => { const out: number[] = []; for (let k = 0; k < K1; k++) { const mid = (pxs[k] + pxs[k + 1]) / 2; if (mid <= hi && mid >= lo) for (const c of cols) out.push(k * n + c); } return out; };
  const glass = { lift: -0.03, crease: 2, tag: 1, ringTag: 0 };
  // side windows: the rear quarter, the rear door and the front door (a pillar is left between them), both sides
  pm.insetRegion(band(443, 390, [10, 11, 12, 13]), 0.09, { ...glass, lift: -0.025 });          // windscreen
  // shut lines: the door edges and the B pillar, a thin recessed strip from the sill to the roof rail on each side
  for (const [hi, lo] of [[330, 327], [243, 238]] as [number, number][]) for (const cols of [[4, 5, 6, 7, 8, 9], [14, 15, 16, 17, 18, 19]]) pm.insetRegion(band(hi, lo, cols), 0.01, { lift: -0.03, crease: 2, tag: 0, ringTag: 0 });
  pm.subdivide(LEVELS);
  // wheel wells: a cylinder per wheel subtracted from the finished body, the cut walls become the dark arch
  let car = pm;
  for (const cz of AXLES) for (const side of [1, -1]) {
    const cyl = PolyMesh.lathe([[ARCH_R * 1.04, 1.25], [ARCH_R * 1.04, 2.6]], { segments: 28 });
    alongX(cyl, 0, WHEEL_R, cz);
    cyl.warp((q) => [side * q[0], q[1], q[2]] as Vec3).orient();
    car = car.boolean(cyl, 'subtract', { cutTag: 6 });
  }
  // side windows: each is a POLYGON read off the side elevation of the reference (z px, y px), with rounded corners, cut THROUGH the body by a boolean (the cut walls are the dark reveal and
  // the cabin seen through the glass), and a glass panel set inside the opening. The front door glass has its front edge on the rake of the A pillar.
  const roundPoly = (pts: [number, number][], rad: number, seg = 4): [number, number][] => {
    const out: [number, number][] = [], cnt = pts.length;
    for (let i = 0; i < cnt; i++) {
      const p = pts[i], a = pts[(i - 1 + cnt) % cnt], b = pts[(i + 1) % cnt], da = Math.hypot(a[0] - p[0], a[1] - p[1]), db = Math.hypot(b[0] - p[0], b[1] - p[1]);
      const ra = Math.min(rad, da * 0.45) / da, rb = Math.min(rad, db * 0.45) / db;
      const s0: [number, number] = [p[0] + (a[0] - p[0]) * ra, p[1] + (a[1] - p[1]) * ra], e0: [number, number] = [p[0] + (b[0] - p[0]) * rb, p[1] + (b[1] - p[1]) * rb];
      for (let k = 0; k <= seg; k++) { const t = k / seg, u = 1 - t; out.push([u * u * s0[0] + 2 * u * t * p[0] + t * t * e0[0], u * u * s0[1] + 2 * u * t * p[1] + t * t * e0[1]]); }
    }
    return out;
  };
  const WINDOWS: [number, number][][] = [
    [[142, 132], [219, 132], [219, 184], [142, 184]],             // rear quarter
    [[243, 132], [322, 132], [322, 185], [243, 185]],             // rear door
    [[334, 132], [386, 132], [434, 185], [334, 185]],             // front door: the front edge follows the A pillar
  ];
  const across = (outline: [number, number][], x0: number, thick: number): PolyMesh => PolyMesh.prism(outline, x0, thick).warp((q) => [q[2], q[1], q[0]] as Vec3).orient();   // an outline in (z, y) extruded along x
  const cutters = new PolyMesh(), panes: PolyMesh[] = [];
  for (const w of WINDOWS) {
    const outline = roundPoly(w.map(([pz, py]) => [Z(pz), Y(py)] as [number, number]), 0.1, 3);
    cutters.append(across(outline, -2.6, 5.2));
    const cx = outline.reduce((a, q) => a + q[0], 0) / outline.length, cyy = outline.reduce((a, q) => a + q[1], 0) / outline.length;
    for (const sd of [1, -1]) panes.push(across(outline.map(([a, b]) => [cx + (a - cx) * 0.985, cyy + (b - cyy) * 0.97] as [number, number]), sd > 0 ? 1.6 : -1.63, 0.03));
  }
  car = car.boolean(cutters.orient(), 'subtract', { cutTag: 6 });
  const glassPanes = new PolyMesh();
  for (const g of panes) glassPanes.append(g);
  car = car.keep((c, tag) => tag !== 6 || (c[1] > Y(290) && Math.abs(c[0]) < 2.3));      // the cutter's lower half lies outside the body: a local boolean can leave a sliver of it, drop the cut walls below the underside and outside the body (the end caps of the through cutters)
  stage.put('body', 'root', car, paintOpt, { wear: false });
  stage.put('glass.sideWindows', 'root', glassPanes, { color: 0x141a20, rough: 0.07, metal: 0.4, pattern: 'glass', smooth: true, creaseAngle: 40 }, { ao: false });
  stage.putTag('glass.windows', 'root', car, 1, { color: 0x141a20, rough: 0.07, metal: 0.4, pattern: 'glass', smooth: true, creaseAngle: 40 });

  // ================================================================ wheels: mud tyres with tread blocks, steel wheels with a beadlock ring and lug nuts
  const lug = (u: number) => smooth(0, 0.1, u) * (1 - smooth(0.52, 0.62, u));
  const tyreCore = (): PolyMesh => {
    const prof: [number, number][] = [[0.43, -0.25], [0.54, -0.31], [0.68, -0.33], [0.79, -0.31]];
    for (let i = 0; i <= 6; i++) { const a = -0.27 + i * 0.09; prof.push([0.846 - 0.05 * (Math.abs(a) / 0.27) ** 6, a]); }
    prof.push([0.79, 0.31], [0.68, 0.33], [0.54, 0.31], [0.43, 0.25]);
    const t = PolyMesh.lathe(prof.map(([rr, a]) => [rr, a * 1.1] as [number, number]), { segments: TYRE_SEG, caps: false });
    t.warp((q) => {
      const r = Math.hypot(q[0], q[2]), a = q[1];
      if (r < 0.79 || Math.abs(a) > 0.31) return q;
      const th = Math.atan2(q[2], q[0]), u = (((th / (Math.PI * 2)) * 26 + (a > 0 ? 0.5 : 0) + 0.15 * a * 4) % 1 + 1) % 1;
      const groove = Math.abs(a) < 0.022 ? 0 : 1, k = (r - 0.038 * (1 - lug(u) * groove)) / r;
      return [q[0] * k, a, q[2] * k] as Vec3;
    });
    t.warp((q) => [q[0] * TS, q[1] * 1.04, q[2] * TS] as Vec3).orient();           // the whole tyre a little bigger
    return t;
  };
  const tyre = (cx: number, cy: number, cz: number): PolyMesh => alongX(tyreCore(), cx, cy, cz);
  /** An open revolved shape (a wheel face) must have its OUTER side facing +x: `orient()` cannot tell outwards on an open mesh, and a face wound the wrong way is culled, so the wheel looked like a black disc with the bolts floating in front of it. */
  const faceOutX = (m: PolyMesh, cx: number): PolyMesh => {
    let sum = 0;
    for (const f of m.faces) { const a = m.verts[f[0]], b = m.verts[f[1]], c = m.verts[f[2]]; if ((a[0] + b[0] + c[0]) / 3 - cx > 0.15) sum += (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]); }
    return sum < 0 ? m.flip() : m;
  };
  const wheelFace = (cx: number, cy: number, cz: number, out: number): PolyMesh => {
    const f = out;                                                    // +1 the outer side, mirrored later
    const rimP: [number, number][] = [[0, 0.2 * f], [0.12, 0.2 * f], [0.17, 0.235 * f], [0.3, 0.205 * f], [0.38, 0.215 * f], [0.415, 0.23 * f], [0.415, -0.2 * f], [0.38, -0.21 * f]];
    return faceOutX(alongX(PolyMesh.lathe(rimP.map(([rr, a]) => [rr * TS, a * 1.04] as [number, number]), { segments: 32, sharp: [5, 6], crease: 1 }), cx, cy, cz), cx);
  };
  const bolts = (cx: number, cy: number, cz: number): PolyMesh => {
    const b = new PolyMesh();
    for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2, py = cy + Math.cos(a) * 0.37 * TS, pz = cz + Math.sin(a) * 0.37 * TS; b.append(alongX(PolyMesh.lathe([[0.02, 0], [0.02, 0.028]], { segments: 6 }), cx + 0.235, py, pz)); }
    for (let i = 0; i < 5; i++) { const a = (i / 5) * Math.PI * 2, py = cy + Math.cos(a) * 0.1 * TS, pz = cz + Math.sin(a) * 0.1 * TS; b.append(alongX(PolyMesh.lathe([[0.022, 0], [0.022, 0.03]], { segments: 6 }), cx + 0.255, py, pz)); }
    return b;
  };
  for (const [joint, mj, cz] of [['wheelFR', 'wheelFL', AXLES[0]], ['wheelRR', 'wheelRL', AXLES[1]]] as [string, string, number][]) {
    stage.put('tyre', joint, tyre(TRACK, WHEEL_R, cz), { color: 0x131315, rough: 0.92, smooth: true, creaseAngle: 55 }, { mirror: true, mirrorJoint: mj });
    stage.put('rim.wheel', joint, wheelFace(TRACK, WHEEL_R, cz, 1), { color: 0x5d6168, rough: 0.5, metal: 0.55, ...SM }, { mirror: true, mirrorJoint: mj });   // painted steel wheels (they were near black: the bolts and the beadlock ring vanished against the tyre)
    stage.put('chrome.bolts', joint, bolts(TRACK, WHEEL_R, cz), { color: 0xc4c8ce, rough: 0.32, metal: 0.9, ...SM }, { mirror: true, mirrorJoint: mj });
  }

  // ================================================================ flared arches: a black plastic lip round each arch on the body, with rivets
  for (const cz of AXLES) {
    const side = 1;
    const path = Array.from({ length: 33 }, (_, i) => { const t = -0.12 + (i / 32) * (Math.PI + 0.24), R = ARCH_R + 0.05; return [side * (101 * K + 0.03), WHEEL_R + R * Math.sin(t), cz + R * Math.cos(t)] as Vec3; });
    const flare = PolyMesh.sweep([[-0.045, -0.12], [0.07, -0.12], [0.07, 0.12], [-0.045, 0.12]], path);
    bevelled(flare, 0.012, 2);
    stage.put('dark.archFlare', 'root', flare, BLACK, { mirror: true });
    const rivets = new PolyMesh();
    for (let i = 1; i < 14; i++) { const t = -0.06 + (i / 14) * (Math.PI + 0.12), R = ARCH_R + 0.05 + 0.03; rivets.append(alongX(PolyMesh.lathe([[0.022, 0], [0.022, 0.014]], { segments: 6 }), side * (101 * K + 0.03 + 0.12), WHEEL_R + R * Math.sin(t) - 0.0, cz + R * Math.cos(t))); }
    stage.put('chrome.flareRivets', 'root', rivets, { color: 0x4a4d52, rough: 0.4, metal: 0.8, ...SM }, { mirror: true });
  }

  // ================================================================ sills: a black tube rail along each side under the doors, with its brackets
  for (const side of [1, -1]) {
    const rail = PolyMesh.sweep(disc(0, 0, 0.055, 0.055, 12), [[side * (95 * K + 0.1), Y(292), Z(472)], [side * (95 * K + 0.1), Y(292), Z(282)]] as Vec3[]);
    stage.put('dark.sillRail', 'root', rail.orient(), STEELBLK);
  }

  // ================================================================ front: winch bumper, bull bar, lamps, grille, skid plate, rear: bumper and lamps
  const FZ = Z(624);
  stage.put('dark.frontBumper', 'root', bevelled(PolyMesh.box([232 * K, 38 * K, 30 * K], [0, Y(268), Z(610)]), 0.025, 3), STEELBLK, { wear: true });
  stage.put('dark.skidPlate', 'root', bevelled(PolyMesh.box([100 * K, 22 * K, 6 * K], [0, Y(290), Z(615)]), 0.012, 2), { color: 0x555a47, rough: 0.6, ...SM });
  for (const sd of [1, -1]) {
    const tube = (pts: Vec3[], r = 0.07) => PolyMesh.sweep(disc(0, 0, r, r, 12), pts).orient();
    stage.put('dark.bullBarUpright', 'root', tube([[sd * 50 * K, Y(250), FZ + 0.03], [sd * 50 * K, Y(225), FZ + 0.1], [sd * 50 * K, Y(213), FZ + 0.12]]), STEELBLK);
  }
  stage.put('dark.bullBarRail', 'root', PolyMesh.sweep(disc(0, 0, 0.07, 0.07, 12), [[-104 * K, Y(213), FZ + 0.1], [-60 * K, Y(213), FZ + 0.12], [60 * K, Y(213), FZ + 0.12], [104 * K, Y(213), FZ + 0.1]] as Vec3[]).orient(), STEELBLK);
  stage.put('dark.grille', 'root', bevelled(PolyMesh.box([100 * K, 24 * K, 5 * K], [0, Y(231), FZ + 0.01]), 0.01, 2), { color: 0x0f1011, rough: 0.6, ...SM });
  stage.put('dark.winch', 'root', alongX(PolyMesh.lathe([[0.17, -0.34], [0.17, 0.34]], { segments: 18 }), 0, Y(247), FZ + 0.1), { color: 0x25272b, rough: 0.5, metal: 0.6, ...SM });
  for (const sd of [1, -1]) {
    const lampOutline = [[56, 219], [84, 219], [84, 240], [56, 240]].map(([a, b]) => [sd * a * K, Y(b)] as [number, number]);
    stage.put('dark.headlampBezel', 'root', PolyMesh.prism(lampOutline, FZ - 0.02, 0.05, { bevel: 0.012, segments: 2 }), { color: 0x16181a, rough: 0.5, ...SM });
    stage.put('lamp.headlampLens', 'root', PolyMesh.prism(lampOutline.map(([x, yy]) => [x * 0.88 + sd * 0.0, (yy - Y(229.5)) * 0.84 + Y(229.5)] as [number, number]), FZ + 0.02, 0.04, { bevel: 0.008, segments: 2 }), { color: 0xcfd6dc, metal: 0.5, rough: 0.06, ...SM });
    stage.put('light.indicator', 'root', PolyMesh.prism([[88, 220], [106, 220], [106, 238], [88, 238]].map(([a, b]) => [sd * a * K, Y(b)] as [number, number]), FZ - 0.02, 0.05, { bevel: 0.008, segments: 2 }), { color: 0xd9861a, metal: 0.2, rough: 0.2, ...SM });
  }
  // rear
  const RZ = Z(113);
  stage.put('dark.rearBumper', 'root', bevelled(PolyMesh.box([232 * K, 30 * K, 20 * K], [0, Y(265), Z(103)]), 0.022, 3), STEELBLK, { wear: true });
  for (const sd of [1, -1]) {
    stage.put('taillamp.tailLamp', 'root', PolyMesh.prism([[89, 179], [98, 179], [98, 217], [89, 217]].map(([a, b]) => [sd * a * K, Y(b)] as [number, number]), RZ + 0.0, -0.06, { bevel: 0.01, segments: 2 }), { color: 0xa01418, metal: 0.3, rough: 0.12, ...SM });
  }
  const rw: [number, number][] = [[-66, 130], [66, 130], [70, 187], [-70, 187]];
  stage.put('dark.rearWindowFrame', 'root', PolyMesh.prism(rw.map(([a, b]) => [a * K, Y(b)] as [number, number]), RZ + 0.01, -0.05, { bevel: 0.012, segments: 2 }), { color: 0x101112, rough: 0.6, ...SM });
  stage.put('glass.rearWindow', 'root', PolyMesh.prism(rw.map(([a, b]) => [a * 0.9 * K, (Y(b) - Y(158.5)) * 0.88 + Y(158.5)] as [number, number]), RZ - 0.02, -0.03, { bevel: 0.006, segments: 1 }), { color: 0x141a20, rough: 0.07, metal: 0.4, pattern: 'glass', ...SM });
  stage.put('dark.plate', 'root', bevelled(PolyMesh.box([30 * K, 12 * K, 3 * K], [0, Y(250), Z(108)]), 0.004, 1), { color: 0xd8d8d0, rough: 0.5, ...SM });
  void plateRes; void plateTexture; void X;

  // ================================================================ roof rack: a tube frame with legs, cross bars and a light bar, carrying jerry cans, a spare, recovery boards and a high-lift jack
  const tube = (pts: Vec3[], r: number, k = 8): PolyMesh => PolyMesh.sweep(disc(0, 0, r, r, k), pts).orient();
  const RY = Y(99), RX = 86 * K, rz0 = Z(150), rz1 = Z(392);
  const rack = new PolyMesh();
  for (const sd of [1, -1]) rack.append(tube([[sd * RX, RY, rz0], [sd * RX, RY, rz1]], 0.035));
  rack.append(tube([[-RX, RY, rz0], [RX, RY, rz0]], 0.035)); rack.append(tube([[-RX, RY, rz1], [RX, RY, rz1]], 0.035));
  for (const px of [195, 240, 285, 330, 360]) rack.append(tube([[-RX, RY, Z(px)], [RX, RY, Z(px)]], 0.026));
  for (const sd of [1, -1]) for (const px of [160, 270, 380]) rack.append(tube([[sd * RX, Y(115), Z(px)], [sd * RX, RY, Z(px)]], 0.035));
  stage.put('dark.roofRack', 'root', rack, STEELBLK);
  // light bar and two spot lamps on the front of the rack
  stage.put('light.lightBar', 'root', bevelled(PolyMesh.box([2.3, 0.1, 0.1], [0, RY + 0.085, rz1 + 0.03]), 0.02, 2), { color: 0xdfe3e6, rough: 0.2, metal: 0.4, ...SM });
  for (const sd of [1, -1]) stage.put('dark.lightBracket', 'root', tube([[sd * 0.8, RY, rz1 + 0.03], [sd * 0.8, RY + 0.06, rz1 + 0.03]], 0.03, 6), STEELBLK);
  for (const sd of [1, -1]) {
    stage.put('dark.spotLamp', 'root', PolyMesh.lathe([[0.1, -0.1], [0.1, 0.1]], { segments: 14 }).warp((q) => [sd * RX + q[0], RY + 0.16 + q[2], rz1 + 0.12 + q[1]] as Vec3).orient(), STEELBLK);
    stage.put('lamp.spotLens', 'root', PolyMesh.lathe([[0.075, 0], [0.075, 0.02]], { segments: 14 }).warp((q) => [sd * RX + q[0], RY + 0.16 + q[2], rz1 + 0.22 + q[1]] as Vec3).orient(), { color: 0xf2e6c4, rough: 0.1, metal: 0.3, ...SM });
    stage.put('dark.spotBracket', 'root', tube([[sd * RX, RY, rz1 + 0.04], [sd * RX, RY + 0.16, rz1 + 0.1]], 0.035, 6), STEELBLK);
  }
  // jerry cans standing on the rear of the rack: a body with a dished side, a handle and a spout cap
  const can = (x: number, zc: number, col: number): void => {
    const body = bevelled(PolyMesh.box([24 * K, 46 * K, 48 * K], [x, Y(97) + 23 * K, zc]), 0.025, 2);
    stage.put('paint.jerryCan', 'root', body, { color: col, rough: 0.6, ...SM }, { wear: true });
    stage.put('dark.jerryHandle', 'root', PolyMesh.sweep(disc(0, 0, 0.018, 0.018, 6), Array.from({ length: 7 }, (_, i) => [x, Y(97) + 46 * K + Math.sin((i / 6) * Math.PI) * 0.12, zc - 0.2 + 0.4 * (i / 6)] as Vec3)).orient(), STEELBLK);
    stage.put('dark.jerryCap', 'root', PolyMesh.lathe([[0.05, 0], [0.05, 0.06]], { segments: 10 }).warp((q) => [x + q[0], Y(97) + 46 * K + q[1], zc + 0.3 + q[2]] as Vec3).orient(), STEELBLK);
  };
  can(-(501 - 551) * K, Z(162), 0x626b4c); can(-(524 - 551) * K, Z(162), 0x626b4c); can(-(501 - 551) * K - 0.0, Z(205), 0x7a2c24);
  // recovery boards: two long boards with grip pockets cut into the top
  const board = bevelled(PolyMesh.box([26 * K, 7 * K, 160 * K], [-(587 - 551) * K, RY + 0.1, Z(222)]), 0.012, 2);
  const pockets = new PolyMesh();
  for (let r = 0; r < 2; r++) for (let i = 0; i < 9; i++) pockets.append(PolyMesh.roundedBox([0.1, 0.05, 0.16], [-(587 - 551) * K + (r ? 0.1 : -0.1), RY + 0.1 + 0.05, Z(222) + 1.25 - i * 0.31], { radius: 0.01, levels: 0 }));
  stage.put('paint.recoveryBoard', 'root', board.boolean(pockets.orient(), 'subtract', { cutTag: 6 }), { color: 0x6f7757, rough: 0.7, ...SM });
  // the spare on the roof: a flat, thinner tyre with its wheel
  const spareCore = tyreCore().warp((q) => [q[0] * 0.79, q[1] * 0.42, q[2] * 0.79] as Vec3).orient();
  stage.put('tyre', 'root', spareCore.warp((q) => [q[0] + (551 - 535) * K, q[1] + RY + 0.22, q[2] + Z(238)] as Vec3).orient(), { color: 0x131315, rough: 0.92, smooth: true, creaseAngle: 55 });
  // high-lift jack along the left rail
  stage.put('paint.highLiftJack', 'root', tube([[(551 - 468) * K, RY + 0.12, Z(150)], [(551 - 468) * K, RY + 0.12, Z(330)]], 0.04, 6), { color: 0xa8281f, rough: 0.5, metal: 0.4, ...SM });
  stage.put('paint.jackBase', 'root', bevelled(PolyMesh.box([0.42, 0.06, 0.5], [(551 - 468) * K, RY + 0.12, Z(160)]), 0.01, 2), { color: 0xa8281f, rough: 0.5, metal: 0.4, ...SM });

  // ================================================================ snorkel up the left A pillar, mirrors, handles, side stripe, mud flaps
  const SNX = (915 - 828) * K;
  stage.put('dark.snorkelTube', 'root', tube([[SNX, Y(196), Z(452)], [SNX + 0.03, Y(165), Z(436)], [SNX + 0.05, Y(135), Z(423)], [SNX + 0.05, Y(122), Z(421)]], 0.075, 10), STEELBLK);
  stage.put('dark.snorkelHead', 'root', PolyMesh.roundedBox([0.5, 0.3, 0.56], [SNX + 0.03, Y(118), Z(418)], { radius: 0.04, levels: 1 }), STEELBLK);
  stage.put('dark.snorkelMouth', 'root', PolyMesh.prism([[SNX - 0.15, Y(120)], [SNX + 0.25, Y(120)], [SNX + 0.25, Y(112)], [SNX - 0.15, Y(112)]], Z(426) - 0.02, 0.05, { bevel: 0.01, segments: 1 }), { color: 0x060606, rough: 0.9, ...SM });
  for (const sd of [1, -1]) {
    stage.put('dark.mirror', 'root', PolyMesh.roundedBox([0.66, 0.42, 0.24], [sd * 1.86, Y(179), Z(433)], { radius: 0.05, levels: 1 }), BLACK, { wear: true });
    stage.put('dark.mirrorArm', 'root', tube([[sd * 1.7, Y(184), Z(440)], [sd * 1.84, Y(180), Z(435)]], 0.05, 8), BLACK);
    for (const hp of [247, 343]) stage.put('dark.doorHandle', 'root', bevelled(PolyMesh.box([0.04, 0.07, 0.3], [sd * (96 * K + 0.015), Y(206), Z(hp)]), 0.012, 2), BLACK);
    stage.put('dark.sideStripe', 'root', bevelled(PolyMesh.box([0.025, 0.05, Z(445) - Z(150)], [sd * (96 * K + 0.005), Y(218), (Z(445) + Z(150)) / 2]), 0.008, 1), { color: 0x1c1e1f, rough: 0.7, ...SM });
    stage.put('dark.mudFlap', 'root', bevelled(PolyMesh.box([0.5, 0.6, 0.04], [sd * 1.55, Y(284), Z(166)]), 0.012, 1), { color: 0x0e0e0f, rough: 0.9, ...SM });
  }

  // ================================================================ rear: the spare wheel on its carrier, a ladder, a mount plate
  const spare = tyreCore().warp((q) => [q[0] * 1.0, q[1] * 1.0, q[2] * 1.0] as Vec3).orient();
  stage.put('tyre', 'root', spare.warp((q) => [q[2], q[0], q[1]] as Vec3).orient().warp((q) => [q[0], q[1] + Y(200), q[2] + Z(93)] as Vec3).orient(), { color: 0x131315, rough: 0.92, smooth: true, creaseAngle: 55 });
  stage.put('rim.spareWheel', 'root', alongX(PolyMesh.lathe([[0, 0.2], [0.12, 0.2], [0.17, 0.235], [0.3, 0.205], [0.38, 0.215], [0.415, 0.23], [0.415, -0.2]].map(([rr, a]) => [rr * TS, a * 1.04] as [number, number]), { segments: 36 }), 0, 0, 0).warp((q) => [q[2], q[1], -q[0]] as Vec3).orient().warp((q) => [q[0], q[1] + Y(200), q[2] + Z(84)] as Vec3).orient(), { color: 0x1a1b1d, rough: 0.55, metal: 0.5, ...SM });
  stage.put('dark.spareCarrier', 'root', bevelled(PolyMesh.box([0.9, 0.9, 0.1], [0, Y(200), Z(110)]), 0.02, 2), STEELBLK);
  for (const sd of [1, -1]) stage.put('dark.ladderRail', 'root', tube([[0.95 + sd * 0.3, Y(214), Z(109) - 0.12], [0.95 + sd * 0.3, Y(122), Z(109) - 0.12]], 0.025, 6), STEELBLK);
  for (let i = 0; i < 8; i++) stage.put('dark.ladderRung', 'root', tube([[0.65, Y(210 - i * 12), Z(109) - 0.12], [1.25, Y(210 - i * 12), Z(109) - 0.12]], 0.02, 6), STEELBLK);

  stage.finish({ ao: o.ao, rays: o.aoRays, wear: o.wear });
  return { name: 'lowpoly-defender', joints: m.joints, parts: m.parts };
}
