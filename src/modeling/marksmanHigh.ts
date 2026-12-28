import { LowPoly } from './lowpoly';
import type { ModelDef, Vec3 } from './model';
import { PolyMesh, type PolyData } from './polymesh';
import { bakeAO, bakeCurvature, shadeColors, wearColors } from './bake';
import { MARKSMAN_JOINTS } from './lowpolyMarksman';

/**
 * The Marksman, HIGH POLY: the same rifle as `lowPolyMarksman` (same pixel-to-cells mapping of the reference sheet, same joints, so it drops in) rebuilt with `PolyMesh`: bevelled receivers,
 * M-LOK pockets cut by boolean, a fluted swept barrel, a lathed muzzle brake with cut ports, a swept trigger guard, one ambient occlusion bake over everything and edge wear on the steel.
 * Material kinds by part name prefix as before (`steel.`, `poly.`, `rubber.`, `dark.`). @experimental
 */
const K = 2.15 / 754;
const z = (px: number) => (590 - px) * K;
const y = (py: number) => (350 - py) * K;
const w = (px: number) => px * K;
const cy = (a: number, b: number) => y((a + b) / 2), cz = (a: number, b: number) => z((a + b) / 2);

const STEEL = 0x3a3d42, STEEL2 = 0x4a4e54, POLY = 0x2b2c2f, POLY2 = 0x38393d, RUBBER = 0x1a1a1b, DARK = 0x0b0c0d, EDGE = 0x8d9096;

type Opt = Record<string, unknown>;

export function marksmanHigh(o: { ao?: boolean; aoRays?: number; wear?: boolean } = {}): ModelDef {
  const m = new LowPoly(MARKSMAN_JOINTS.map((j) => ({ ...j, offset: [...j.offset] as Vec3 })));
  type Staged = { name: string; joint: string; mesh: PolyData; opt: Opt; wear: boolean };
  const staged: Staged[] = [];
  const SM = { smooth: true, creaseAngle: 38 };
  const steel: Opt = { color: STEEL, rough: 0.42, metal: 0.65, ...SM }, steel2: Opt = { color: STEEL2, rough: 0.4, metal: 0.7, ...SM };
  const poly: Opt = { color: POLY, rough: 0.72, ...SM }, poly2: Opt = { color: POLY2, rough: 0.7, ...SM };
  const mirrored = (d: PolyData): PolyData => ({ verts: d.verts.map((v) => [-v[0], v[1], v[2]] as Vec3), faces: d.faces.map((f) => [...f].reverse()) });
  /** Stage a mesh: faces tagged 6 (boolean cut walls) become their own dark part; `mirror` also adds the left-right copy; `wear` lightens its edges. */
  const put = (name: string, joint: string, mesh: PolyMesh | PolyData, opt: Opt, flags: { mirror?: boolean; wear?: boolean } = {}) => {
    const wear = flags.wear ?? String(opt.color) !== String(POLY);
    const parts: [string, PolyData, Opt, boolean][] = [];
    if (mesh instanceof PolyMesh) {
      const main = mesh.part(0);
      if (main.faces.length) parts.push([name, main, opt, wear]);
      const cut = mesh.part(6);
      if (cut.faces.length) parts.push(['dark.' + name.replace(/^[a-z]+\./, '') + 'Cut', cut, { color: DARK, rough: 0.9, smooth: false }, false]);
    } else parts.push([name, mesh, opt, wear]);
    for (const [n, d, op, wr] of parts) { staged.push({ name: n, joint, mesh: d, opt: op, wear: wr }); if (flags.mirror) staged.push({ name: n, joint, mesh: mirrored(d), opt: op, wear: wr }); }
  };
  /** A box given by pixel ranges of the left profile: z from a to b, y from top to bottom, and a width in px from the top view. Bevelled. */
  const bevelled = (b: PolyMesh, r: number, seg: number): PolyMesh => { b.bevel(r, { segments: seg, angle: 30 }); return b; };
  const pxBox = (za: number, zb: number, ya: number, yb: number, widthPx: number, r = 0.005, seg = 2, cx = 0): PolyMesh =>
    bevelled(PolyMesh.box([w(widthPx), w(yb - ya), w(zb - za)], [cx, cy(ya, yb), cz(za, zb)]), r, seg);
  /** A solid made from a SIDE OUTLINE of the reference (a polygon of [z px, y px] points of the left profile, convex or nearly), extruded across `widthPx` (centred, or at `cx`) and bevelled. */
  const sideExtrude = (outline: [number, number][], widthPx: number, r = 0.006, seg = 3, cx = 0): PolyMesh => {
    const pm = PolyMesh.prism(outline.map(([zp, yp]) => [z(zp), y(yp)] as [number, number]), -w(widthPx) / 2, w(widthPx));
    pm.warp((q) => [cx + q[2], q[1], q[0]] as Vec3).orient();
    return bevelled(pm, r, seg);
  };
  /** Rotate a mesh built round the Y axis (lathe) so its axis runs along +z at (x0, y0, z0). */
  const alongZ = (pm: PolyMesh, x0: number, y0: number, z0: number): PolyMesh => pm.warp((q) => [x0 + q[0], y0 + q[2], z0 + q[1]] as Vec3).orient();

  // ================================================================ receiver: upper (ejection port), lower, rear block, trigger housing, magwell, chassis arm
  const upper = sideExtrude([[410, 247], [541, 247], [549, 250], [601, 274], [618, 277], [618, 300], [410, 300]], 45, 0.006, 3);
  const portCut = PolyMesh.roundedBox([0.03, w(16), w(70)], [-w(22.5) + 0.002, cy(268, 284), cz(430, 500)], { radius: 0.003, levels: 1 });
  put('steel.upperReceiver', 'root', upper.boolean(portCut, 'subtract', { cutTag: 6 }), steel);
  put('steel.lowerReceiver', 'root', pxBox(412, 548, 291, 332, 43, 0.005, 2), steel2);
  put('steel.receiverRear', 'root', pxBox(548, 616, 296, 322, 45, 0.008, 3), steel);
  put('poly.chassisArm', 'root', pxBox(598, 694, 309, 348, 33, 0.006, 2), poly);
  put('steel.triggerHousing', 'root', pxBox(549, 606, 300, 350, 43, 0.005, 2), steel2);
  put('poly.magwell', 'root', pxBox(410, 498, 322, 346, 44, 0.005, 2), poly);

  // ================================================================ top rail with its teeth (one merged part)
  const rail = pxBox(208, 545, 245, 250, 18, 0.0015, 1);
  const teeth = new PolyMesh();
  for (let i = 0; i < 25; i++) teeth.append(bevelled(PolyMesh.box([w(20), w(6), w(8.4)], [0, y(243), z(214 + i * 13.4)]), 0.0012, 1));
  put('steel.topRail', 'root', rail.append(teeth), steel2);

  // ================================================================ handguard: wide front, narrower rear, M-LOK pockets (cut by boolean) in two rows on both sides, cap
  const hgFront = pxBox(208, 296, 247, 300, 54, 0.012, 4), hgRear = pxBox(296, 412, 247, 300, 43, 0.012, 4);
  const pockets = (hostHalf: number, zLo: number, zHi: number): PolyMesh => {
    const cut = new PolyMesh();
    for (let r = 0; r < 2; r++) for (let i = 0; i < 6; i++) {
      const x0 = 222 + i * 28 + (r ? 14 : 0), zc = z(x0 + 7);
      if (zc > zLo || zc < zHi) continue;
      for (const s of [1, -1]) cut.append(PolyMesh.roundedBox([0.02, w(5.2), w(21)], [s * (hostHalf + 0.002), y(r ? 289 : 266), zc], { radius: 0.0035, levels: 1 }));
    }
    return cut;
  };
  put('poly.handguardFront', 'handguard', hgFront.boolean(pockets(w(54) / 2, z(208), z(296)), 'subtract', { cutTag: 6 }), poly);
  put('poly.handguardRear', 'handguard', hgRear.boolean(pockets(w(43) / 2, z(296), z(412)), 'subtract', { cutTag: 6 }), poly);
  put('steel.handguardCap', 'handguard', bevelled(PolyMesh.box([w(54) + 0.006, w(53) + 0.004, w(10)], [0, cy(247, 300), z(210)]), 0.006, 2), steel2);

  // ================================================================ barrel: fluted and swept along z, plus the plain part inside the handguard; muzzle brake lathed with cut ports and a bore
  const R = w(10.5), FL = 6, fluteDepth = 0.0042;
  const fluted: [number, number][] = Array.from({ length: 72 }, (_, i) => {
    const a = (i / 72) * Math.PI * 2, c = Math.cos(a * FL), f = Math.max(0, c) ** 2, r = R - fluteDepth * f;
    return [r * Math.cos(a), r * Math.sin(a)] as [number, number];
  });
  const barrelPath = (a: number, b: number, n: number): Vec3[] => Array.from({ length: n }, (_, i) => [0, y(277), z(a) + (z(b) - z(a)) * (i / (n - 1))] as Vec3);
  put('steel.barrel', 'root', PolyMesh.sweep(fluted, barrelPath(212, 100, 7)).orient(), steel);
  put('steel.barrelBreech', 'root', PolyMesh.sweep(Array.from({ length: 24 }, (_, i) => [R * Math.cos((i / 24) * Math.PI * 2), R * Math.sin((i / 24) * Math.PI * 2)] as [number, number]), barrelPath(420, 212, 2)).orient(), steel);
  const brakeRadius = w(12.5), bz0 = z(110), bz1 = z(52);
  const brakeProfile: [number, number][] = [[brakeRadius * 0.82, bz0], [brakeRadius, bz0 + 0.004], [brakeRadius, bz1 - 0.006], [brakeRadius * 0.9, bz1]];
  let brake = alongZ(PolyMesh.lathe(brakeProfile.map(([r, zz]) => [r, zz] as [number, number]), { segments: 32, sharp: [1, 2], crease: 1 }), 0, y(277), 0);
  const brakeCuts = new PolyMesh();
  for (let i = 0; i < 4; i++) brakeCuts.append(PolyMesh.roundedBox([0.2, w(11), w(5)], [0, y(277), z(98 - i * 12)], { radius: 0.002, levels: 1 }));
  brakeCuts.append(alongZ(PolyMesh.lathe([[w(4.6), bz1 - 0.06], [w(4.6), bz1 + 0.01]], { segments: 16 }), 0, y(277), 0));
  put('steel.muzzleBrake', 'muzzle', brake.boolean(brakeCuts.orient(), 'subtract', { cutTag: 6 }), steel2);

  // ================================================================ shared helpers for the rest
  /** A rounded-rectangle outline (superellipse of exponent p) with half sizes a (profile x) and b (profile y). */
  const rrect = (a: number, b: number, p = 4, n = 20): [number, number][] => Array.from({ length: n }, (_, i) => {
    const t = (i / n) * Math.PI * 2, c = Math.cos(t), s = Math.sin(t);
    return [a * Math.sign(c) * Math.abs(c) ** (2 / p), b * Math.sign(s) * Math.abs(s) ** (2 / p)] as [number, number];
  });
  /** A path in the vertical plane of the rifle from (z px, y px) points of the left profile. */
  const pathPx = (pts: [number, number][]): Vec3[] => pts.map(([zp, yp]) => [0, y(yp), z(zp)] as Vec3);
  /** Rotate a lathe (axis Y) so its axis runs along x at (x0, y0, z0). */
  const alongX = (pm: PolyMesh, x0: number, y0: number, z0: number): PolyMesh => pm.warp((q) => [x0 + q[1], y0 + q[0], z0 + q[2]] as Vec3).orient();

  // ================================================================ trigger guard (swept U), trigger, selector and release hardware
  put('steel.triggerGuard', 'root', PolyMesh.sweep(rrect(w(1.7), w(2.8), 4, 16), pathPx([[498, 326], [498, 340], [500, 350], [507, 355.5], [521, 357], [535, 355], [543, 349], [546, 338], [546, 324]]).map((p) => p)).orient(), steel2);
  put('steel.trigger', 'root', PolyMesh.sweep(rrect(w(1.3), w(1.5), 4, 14), pathPx([[519, 328], [520, 337], [522, 345], [525, 350]]), { scale: (t) => [1, 1 - 0.2 * t] }).orient(), steel2);
  put('steel.magRelease', 'root', bevelled(PolyMesh.box([w(5), w(8), w(10)], [w(23.5), cy(318, 332), z(484)]), 0.003, 2), steel2, { mirror: true });
  put('steel.boltRelease', 'root', bevelled(PolyMesh.box([w(3), w(12), w(5)], [w(23), cy(296, 310), z(560)]), 0.003, 2), steel2);
  const sel = alongX(PolyMesh.lathe([[w(4.5), 0], [w(4.5), w(2)], [w(3), w(2.6)], [w(3), w(4)]], { segments: 18, sharp: [1], crease: 1 }), w(21.5), y(318), z(568)).orient();
  put('steel.selectorPivot', 'root', sel, steel, { mirror: true });
  put('steel.selectorLever', 'root', bevelled(PolyMesh.box([w(2), w(3), w(14)], [w(27), y(318), z(572)]), 0.0015, 1), steel);

  // ================================================================ magazine: swept rounded section along a slightly curved path (taper, forward curve), grooves cut by boolean, rubber base plate
  const magPath = Array.from({ length: 9 }, (_, i) => { const t = i / 8; return [0, y(334 + 98 * t), z(456 - 8 * t ** 1.5)] as Vec3; });
  const magBody = PolyMesh.sweep(rrect(w(38), w(20), 5, 24), magPath, { scale: (t) => [1 + 0.05 * t, 1] }).orient();
  const grooves = new PolyMesh();
  for (const sd of [1, -1]) {
    for (const [ya, yb, wz] of [[344, 372, 50], [380, 408, 50]] as [number, number, number][]) grooves.append(PolyMesh.roundedBox([0.02, w(yb - ya), w(wz)], [sd * (w(20) + 0.0046), cy(ya, yb), z(453 - (ya - 334) * 0.07)], { radius: 0.004, levels: 0 }));
    for (let i = 0; i < 5; i++) grooves.append(PolyMesh.roundedBox([0.02, w(1.6), w(44)], [sd * (w(20) + 0.0046), y(416 + i * 3.2), z(449 - i * 0.2)], { radius: 0.001, levels: 0 }));
  }
  put('poly.magazine', 'mag', magBody.boolean(grooves.orient(), 'subtract', { cutTag: 6 }), poly);
  put('rubber.magBase', 'mag', bevelled(PolyMesh.box([w(43), w(4.4), w(84)], [0, y(431), z(448)]), 0.004, 2), { color: RUBBER, rough: 0.9, ...SM });

  // ================================================================ pistol grip: swept oval that leans back and tapers, rubber backstrap, a screw
  const gripPath = Array.from({ length: 13 }, (_, i) => { const t = i / 12; return [0, y(343 + 66 * t), z(574 + 26 * t + 3 * Math.sin(Math.PI * t))] as Vec3; });
  const gripMesh = PolyMesh.sweep(rrect(w(31), w(18), 3.2, 28), gripPath, { scale: (t) => { const flare = 0.11 * Math.max(0, (t - 0.82) / 0.18) ** 1.5; return [1 - 0.26 * t + flare, 1 - 0.14 * t + flare * 0.7]; } }).orient();
  gripMesh.pull([0, y(372), z(572)], w(15), [0, 0, -w(3.4)]);       // the finger groove on the front strap
  gripMesh.pull([0, y(392), z(578)], w(10), [0, 0, -w(2)]);
  put('poly.pistolGrip', 'root', gripMesh, poly2);
  put('rubber.gripBackstrap', 'root', bevelled(PolyMesh.box([w(22), w(50), w(3.2)], [0, y(376), z(603.2)]), 0.002, 2), { color: RUBBER, rough: 0.9, ...SM });
  put('steel.gripScrew', 'root', alongX(PolyMesh.lathe([[w(2.6), 0], [w(2.6), w(1.2)], [w(1.6), w(1.2)]], { segments: 12, sharp: [1], crease: 1 }), w(15.8), y(370), z(586)), steel, { mirror: true });

  // ================================================================ chassis stock: a neck swept from the receiver, a lofted body with side pockets, cheek riser, adjuster knobs, rubber butt pad
  put('poly.stockNeck', 'root', PolyMesh.sweep(rrect(w(14.5), w(13.5), 4, 20), [[0, cy(289, 316), z(612)], [0, cy(289, 316), z(652)], [0, cy(289, 316), z(694)]] as Vec3[]).orient(), poly);
  const stock = sideExtrude([[653, 276], [803, 276], [804, 379], [701, 376], [683, 368], [666, 348], [654, 324]], 36, 0.012, 4);
  const panelCuts = new PolyMesh();
  for (const sd of [1, -1]) panelCuts.append(PolyMesh.roundedBox([0.02, w(54), w(88)], [sd * (w(36) / 2 + 0.0046), cy(318, 372), cz(688, 776)], { radius: 0.005, levels: 0 }));
  put('poly.stockBody', 'root', stock.boolean(panelCuts.orient(), 'subtract', { cutTag: 6 }), poly);
  put('steel.neckCollar', 'root', alongZ(PolyMesh.lathe([[w(16.4), z(648)], [w(16.4), z(660)]], { segments: 28 }), 0, cy(289, 316), 0).orient(), steel2);
  put('poly.cheekRiser', 'root', sideExtrude([[670, 269], [758, 269], [764, 277], [664, 277]], 29, 0.006, 3), poly2);
  for (const sd of [1, -1]) {
    put('steel.stockKnob', 'root', alongX(PolyMesh.lathe([[w(5), 0], [w(5), w(2.6)], [w(3.4), w(3.2)], [w(3.4), w(4.8)]], { segments: 20, sharp: [1], crease: 1 }), sd * w(19.2), y(338), z(712)).orient(), steel2);
    put('steel.stockScrew', 'root', alongX(PolyMesh.lathe([[w(2.4), 0], [w(2.4), w(1)]], { segments: 10 }), sd * w(18.2), y(360), z(740)).orient(), steel);
  }
  // two thumbwheels (cheek height, length of pull): lathed with 28 sides and creased rims, one on each side
  for (const sd of [1, -1]) {
    put('steel.thumbwheelLength', 'root', alongX(PolyMesh.lathe([[w(5.6), 0], [w(6), w(1)], [w(6), w(5)], [w(5.6), w(6)], [w(3), w(6.4)]], { segments: 28, sharp: [1, 2, 3], crease: 1 }), sd * w(19.2), y(339), z(716)).orient(), steel2);
    put('steel.thumbwheelHeight', 'root', alongX(PolyMesh.lathe([[w(6.2), 0], [w(6.4), w(1)], [w(6.4), w(3.6)], [w(6.2), w(4.6)], [w(3), w(5)]], { segments: 28, sharp: [1, 2, 3], crease: 1 }), sd * w(19.2), y(322), z(757)).orient(), steel2);
  }
  // the butt pad: a bevelled slab with vertical ribs cut into its rear face
  const padRibs = new PolyMesh();
  for (let i = 0; i < 9; i++) padRibs.append(PolyMesh.roundedBox([w(1.4), w(78), 0.012], [-w(15) + i * w(3.75), cy(290, 372), z(810.4)], { radius: 0.0008, levels: 0 }));
  put('rubber.buttPad', 'root', bevelled(PolyMesh.box([w(34.6), w(92), w(8)], [0, cy(285, 377), z(806)]), 0.006, 3).boolean(padRibs.orient(), 'subtract', { cutTag: 6 }), { color: RUBBER, rough: 0.95, ...SM });

  // ================================================================ bolt: a lathed body, a swept handle leaning back and out, a round knob (all on the bolt joint, which slides)
  put('steel.boltBody', 'bolt', alongZ(PolyMesh.lathe([[w(7), z(500)], [w(7), z(530)], [w(7.6), z(534)], [w(7.6), z(540)], [w(7), z(544)], [w(7.2), z(622)]], { segments: 20, sharp: [2, 3], crease: 1 }), 0, y(277), 0), steel2);
  put('steel.boltHandle', 'bolt', PolyMesh.sweep(rrect(w(3.4), w(3.4), 2, 12), [[-w(7), y(277), z(534)], [-w(16), y(278), z(538)], [-w(26), y(279.5), z(543)], [-w(34), y(281), z(548)]] as Vec3[], { scale: (t) => 1 - 0.12 * t }).orient(), steel2);
  put('steel.boltKnob', 'bolt', alongX(PolyMesh.lathe([[0, 0], [w(5), w(1.6)], [w(7.6), w(4.6)], [w(8.5), w(7.4)], [w(7), w(9.6)], [w(5.2), w(10.2)]], { segments: 22 }), -w(42.4), y(283), z(551)).orient(), steel2);

  // ================================================================ sights on the rail: front post in a hood on the handguard, rear aperture ring on the sight joint
  const EYE = 228, sightTop = y(EYE);        // the eye line when aiming is pixel row 228 of the reference (MARKSMAN_VIEW.aimOffset): the front post tip and the middle of the rear aperture both sit on it
  put('steel.frontSightBase', 'handguard', bevelled(PolyMesh.box([w(21), w(6), w(17)], [0, y(245.5), z(236)]), 0.003, 2), steel);
  put('steel.frontSightPost', 'handguard', bevelled(PolyMesh.box([w(2.6), sightTop - y(247), w(3.6)], [0, (sightTop + y(247)) / 2, z(236)]), 0.0012, 1), steel);
  for (const sd of [1, -1]) put('steel.frontSightEar', 'handguard', bevelled(PolyMesh.box([w(2.4), sightTop - y(247) - w(4), w(8)], [sd * w(5.5), (sightTop + y(247) - w(4)) / 2, z(236)]), 0.0015, 1), steel);
  const apT = y(EYE - 13), apB = y(EYE + 13), apMid = (apT + apB) / 2, apR = (apT - apB) / 2;
  put('steel.rearSightBase', 'sight', bevelled(PolyMesh.box([w(21), w(6), w(17)], [0, y(245.5), z(430)]), 0.003, 2), steel);
  put('steel.rearApertureRing', 'sight', PolyMesh.sweep([[-w(1.5), -w(2)], [w(1.5), -w(2)], [w(1.5), w(2)], [-w(1.5), w(2)]], Array.from({ length: 24 }, (_, i) => [apR * 0.82 * Math.cos((i / 24) * Math.PI * 2), apMid + apR * 0.82 * Math.sin((i / 24) * Math.PI * 2), z(430)] as Vec3), { closed: true }).orient(), steel);
  // (the ring is held by one thin stem under it: side posts would stand INSIDE the ring and show as two bars when aiming)
  put('steel.rearSightStem', 'sight', bevelled(PolyMesh.box([w(2.6), w(8), w(4)], [0, y(EYE + 13 + 4), z(430)]), 0.0012, 1), steel);

  // ================================================================ details: take-down pin heads, ejection port cover latch, forward assist, rail screws
  for (const sd of [1, -1]) {
    put('steel.takedownPin', 'root', alongX(PolyMesh.lathe([[w(3.2), 0], [w(3.2), w(1.6)], [w(2.2), w(1.6)]], { segments: 14, sharp: [1], crease: 1 }), sd * w(21.6), y(318), z(425)).orient(), steel2);
    put('steel.pivotPin', 'root', alongX(PolyMesh.lathe([[w(3.2), 0], [w(3.2), w(1.6)], [w(2.2), w(1.6)]], { segments: 14, sharp: [1], crease: 1 }), sd * w(21.6), y(318), z(540)).orient(), steel2);
  }
  put('steel.forwardAssist', 'root', alongZ(PolyMesh.lathe([[w(4.2), z(560)], [w(4.2), z(566)], [w(3), z(569)]], { segments: 12 }), -w(24), y(262), 0).orient(), steel2);

  return finish();

  function finish(): ModelDef {
    // ---- bake: ambient occlusion from the whole rifle, edge wear on the steel, both into the vertex colours
    const ao = o.ao === false ? null : bakeAO(staged.map((q) => ({ verts: q.mesh.verts, faces: q.mesh.faces })), { rays: o.aoRays ?? 20, distance: 0.12, bias: 0.002 });
    staged.forEach((q, i) => {
      let colours: number[] | undefined;
      const base = typeof q.opt.color === 'number' ? (q.opt.color as number) : undefined;
      if (base !== undefined) {
        const wornColours = o.wear !== false && q.wear ? wearColors(base, bakeCurvature(q.mesh), { edgeColor: EDGE, amount: 0.55, dirt: 0.25, scale: 25 }) : null;
        if (ao) colours = shadeColors(wornColours ?? base, ao[i], 0.75);
        else if (wornColours) colours = wornColours;
      }
      m.mesh(q.name, q.joint, q.mesh.verts, q.mesh.faces, q.opt as never, colours);
    });
    return { name: 'marksman-high', joints: m.joints, parts: m.parts };
  }
}
