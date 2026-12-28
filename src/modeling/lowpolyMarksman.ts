import type { JointDef, ModelDef } from './model';
import { LowPoly } from './lowpoly';

/**
 * The Marksman: a modern bolt-action chassis rifle (M-LOK handguard, top rail, fluted barrel with a muzzle brake, adjustable stock, AR-style grip and magazine), modelled from a
 * reference sheet (top, left and right profile, three-quarter view; `tools/fixtures/marksman-ref.png` is the sheet, not a real gun).
 *
 * HOW IT WAS TRACED. Every number below is a PIXEL of the left-profile panel of that sheet (the rifle is 754 px long there), turned into cells by three tiny functions: `z(px)` along the
 * rifle (+z = towards the muzzle, the origin is the pistol grip), `y(py)` up, `w(px)` for a width taken from the top view. 1 cell = 0.5 m, the rifle is 2.15 cells (1.07 m) long.
 * To change a part, move its pixels, not its cells, and compare again: `npm run ai -- inspect --unit lowpoly-marksman --parts --ref marksman-ref.png --refs "..."`.
 *
 * THE MODEL FOR A GAME. Origin = grip; barrel along +z; up = +y. Joints: `root` (grip), `bolt` (slides back along -z to cycle; the handle is on the SHOOTER'S RIGHT, which is -x in this
 * engine), `mag`, `handguard`, `sight` (the rear aperture), `muzzle` (bullets and flashes start here). Material kinds by name prefix: `steel.`, `poly.`, `rubber.`, `dark.`.
 * `MARKSMAN_VIEW` has the first-person offsets that put the sights on the eye line.
 * @experimental
 */
export const MARKSMAN_JOINTS: JointDef[] = [
  { name: 'root', offset: [0, 0, 0] },
  { name: 'bolt', parent: 'root', offset: [0, 0.208, 0.15] },
  { name: 'mag', parent: 'root', offset: [0, 0.043, 0.385] },
  { name: 'handguard', parent: 'root', offset: [0, 0.195, 0.8] },
  { name: 'sight', parent: 'root', offset: [0, 0.348, 0.456] },
  { name: 'muzzle', parent: 'root', offset: [0, 0.208, 1.534] },
];

/** First-person placement for `Viewmodel`: `vm.offset`, `vm.aimOffset`, `vm.sprintOffset`. The aperture (the rear sight) is on the eye line when aiming. */
/** The muzzle in the rifle's frame (cells from the pistol grip: right, up, forward): `viewmodel.muzzle = MARKSMAN_MUZZLE` so a flash starts at the end of the barrel. */
export const MARKSMAN_MUZZLE = [0, 0.208, 1.534] as [number, number, number];
export const MARKSMAN_VIEW = { offset: [0.24, -0.56, 0.4] as [number, number, number], aimOffset: [0, -0.348, 0.5] as [number, number, number], sprintOffset: [0.2, -0.68, 0.45] as [number, number, number] };

// ---- the reference sheet, left profile: 1 px = K cells; origin at the grip (px 590, 350)
const K = 2.15 / 754;
const z = (px: number) => (590 - px) * K;
const y = (py: number) => (350 - py) * K;
const w = (px: number) => px * K;            // a width or length in px

const STEEL = 0x3a3d42, STEEL2 = 0x4a4e54, POLY = 0x2b2c2f, POLY2 = 0x38393d, RUBBER = 0x1a1a1b, DARK = 0x0b0c0d;

export function lowPolyMarksman(): ModelDef {
  const m = new LowPoly(MARKSMAN_JOINTS.map((j) => ({ ...j, offset: [...j.offset] as [number, number, number] })));
  const steel = { color: STEEL, rough: 0.42, metal: 0.65 }, steel2 = { color: STEEL2, rough: 0.4, metal: 0.7 }, poly = { color: POLY, rough: 0.72 }, poly2 = { color: POLY2, rough: 0.7 }, dark = { color: DARK, rough: 0.9 };
  const cy = (a: number, b: number) => y((a + b) / 2), hh = (a: number, b: number) => w(b - a) / 2;   // centre height / half height of a pixel range
  const cz = (a: number, b: number) => z((a + b) / 2), hl = (a: number, b: number) => w(b - a) / 2;   // centre z / half length of an x pixel range

  // ---- receiver: upper (ejection port, bolt), lower (trigger group), the rear block and the rail on top
  m.box('steel.upperReceiver', 'root', [0, cy(247, 300), cz(410, 545)], [w(45) / 2, hh(247, 300), hl(410, 545)], { ...steel, bevel: 0.012 });
  m.box('steel.lowerReceiver', 'root', [0, cy(291, 332), cz(412, 548)], [w(43) / 2, hh(291, 332), hl(412, 548)], { ...steel2, bevel: 0.012 });
  m.box('steel.receiverRear', 'root', [0, cy(265, 322), cz(545, 616)], [w(45) / 2, hh(265, 322), hl(545, 616)], { ...steel, bevel: 0.015 });
  m.box('poly.chassisArm', 'root', [0, cy(309, 348), cz(598, 694)], [w(33) / 2, hh(309, 348), hl(598, 694)], { ...poly, bevel: 0.012 });   // the lower body runs back under the neck into the stock
  m.box('steel.triggerHousing', 'root', [0, cy(300, 350), cz(549, 606)], [w(43) / 2, hh(300, 350), hl(549, 606)], { ...steel2, bevel: 0.012 });   // the body behind the trigger and over the grip. It starts BEHIND the trigger guard: the opening for the trigger (x 498-546, y 332-357) stays clear
  m.box('steel.topRail', 'root', [0, cy(245, 250), cz(208, 545)], [w(18) / 2, hh(245, 250), hl(208, 545)], { ...steel2, bevel: 0.002 });
  for (let i = 0; i < 25; i++) m.box('steel.railRib', 'root', [0, y(243), z(214 + i * 13.4)], [w(10), w(3), w(4.2)], steel2);   // the teeth of the Picatinny rail
  m.box('dark.ejectionPort', 'root', [-w(22.6), cy(268, 284), cz(430, 500)], [w(1.5), hh(268, 284), hl(430, 500)], dark);      // right side (-x)

  // ---- handguard: wide front part and a narrower rear part, M-LOK slots in two rows on both sides
  m.box('poly.handguardFront', 'handguard', [0, cy(247, 300), cz(208, 296)], [w(54) / 2, hh(247, 300), hl(208, 296)], { ...poly, bevel: 0.014 });
  m.box('poly.handguardRear', 'handguard', [0, cy(247, 300), cz(296, 412)], [w(43) / 2, hh(247, 300), hl(296, 412)], { ...poly, bevel: 0.014 });
  for (let r = 0; r < 2; r++) for (let i = 0; i < 6; i++) {
    const x0 = 222 + i * 28 + (r ? 14 : 0), yy = r ? 289 : 266;
    m.box('dark.mlokSlot', 'handguard', [w(27.4 + (i > 2 ? -5.5 : 0)), y(yy), z(x0 + 7)], [w(0.6), w(2.6), w(10.5)], { ...dark, mirrorTo: 'handguard' });
  }
  m.box('steel.handguardCap', 'handguard', [0, cy(247, 300), z(210)], [w(54) / 2 + 0.003, hh(247, 300) + 0.002, w(5)], { ...steel2, bevel: 0.01 });

  // ---- barrel and muzzle brake (barrel is wider in the top view than it looks from the side: round, 0.06 across)
  m.limb('steel.barrel', 'root', { from: [0, y(277), z(212)], to: [0, y(277), z(100)], r0: w(10.5), r1: w(10.5), n: 10, ...steel });
  m.box('steel.muzzleBrake', 'muzzle', [0, y(277), cz(52, 110)], [w(12.5), w(12.5), hl(52, 110)], { ...steel2, bevel: 0.008 });
  for (let i = 0; i < 4; i++) {                                                    // ports, flush on both sides and on top, evenly spaced
    const pz = z(98 - i * 12);
    m.box('dark.brakePort', 'muzzle', [w(12.6), y(277), pz], [w(0.5), w(5), w(3.5)], { ...dark, mirrorTo: 'muzzle' });
    m.box('dark.brakeTopPort', 'muzzle', [0, y(277) + w(12.6), pz], [w(5), w(0.5), w(3.5)], dark);
  }

  // ---- iron sights on the rail (flip-up style): a front post in a hood and a rear aperture, on the eye line
  const sightTop = y(222);
  m.box('steel.frontSightBase', 'handguard', [0, y(245.5), z(236)], [w(10.5), w(3), w(8.5)], { ...steel, bevel: 0.004 });
  m.box('steel.frontSightPost', 'handguard', [0, (sightTop + y(247)) / 2, z(236)], [w(1.3), (sightTop - y(247)) / 2, w(1.8)], steel);
  m.box('steel.frontSightEarL', 'handguard', [w(5.5), (sightTop + y(247) - w(4)) / 2, z(236)], [w(1.2), (sightTop - y(247) - w(2)) / 2, w(4)], steel);
  m.box('steel.frontSightEarR', 'handguard', [-w(5.5), (sightTop + y(247) - w(4)) / 2, z(236)], [w(1.2), (sightTop - y(247) - w(2)) / 2, w(4)], steel);
  const apT = y(220), apB = y(246);
  m.box('steel.rearSightBase', 'sight', [0, y(245.5), z(430)], [w(10.5), w(3), w(8.5)], { ...steel, bevel: 0.004 });
  m.box('steel.rearApertureLeft', 'sight', [w(5), (apT + apB) / 2, z(430)], [w(1.6), (apT - apB) / 2, w(3)], steel);
  m.box('steel.rearApertureRight', 'sight', [-w(5), (apT + apB) / 2, z(430)], [w(1.6), (apT - apB) / 2, w(3)], steel);
  m.box('steel.rearApertureTop', 'sight', [0, apT - w(1.2), z(430)], [w(6.6), w(1.2), w(3)], steel);
  m.box('steel.rearApertureBottom', 'sight', [0, apB + w(4), z(430)], [w(5.2), w(4.2), w(2.6)], steel);

  // ---- bolt: a long body, the handle on the right (-x) leaning back and out, a round knob
  m.limb('steel.boltBody', 'bolt', { from: [0, y(277), z(500)], to: [0, y(277), z(622)], r0: w(7), r1: w(7.5), n: 10, ...steel2 });
  m.limb('steel.boltHandle', 'bolt', { from: [-w(7), y(277), z(534)], to: [-w(34), y(280), z(548)], r0: w(3.4), r1: w(3), n: 8, ...steel2 });
  m.limb('steel.boltKnob', 'bolt', { from: [-w(33), y(280), z(548)], to: [-w(42), y(284), z(552)], r0: w(7.5), r1: w(8.5), n: 10, capFrom: true, capTo: true, ...steel2 });

  // ---- trigger group, magazine and pistol grip
  m.box('steel.triggerGuardFront', 'root', [0, y(342), z(498)], [w(6), hh(327, 357), w(2.4)], { ...steel2, bevel: 0.002 });
  m.box('steel.triggerGuardBottom', 'root', [0, y(355.4), cz(501, 543)], [w(5.6), w(2), hl(501, 543)], { ...steel2, bevel: 0.002 });
  m.box('steel.triggerGuardRear', 'root', [0, y(340), z(545)], [w(6), hh(325, 355), w(2.4)], { ...steel2, bevel: 0.002 });
  m.box('dark.trigger', 'root', [0, y(338), z(522)], [w(2.4), w(9), w(2.4)], steel2);
  m.loft('poly.magazine', 'mag', [
    { y: y(334), w: w(40) / 2, d: hl(418, 494), z: z(456) }, { y: y(386), w: w(40) / 2, d: hl(414, 492), z: z(453) },
    { y: y(428), w: w(40) / 2, d: hl(408, 488), z: z(448) },
  ], { ...poly, n: 8 });
  m.box('rubber.magBase', 'mag', [0, y(431), z(448)], [w(43) / 2, w(2.2), hl(406, 490)], { color: RUBBER, rough: 0.9, bevel: 0.004 });
  m.box('poly.magwell', 'root', [0, cy(322, 346), cz(410, 498)], [w(46) / 2, hh(322, 346), hl(410, 498)], { ...poly2, bevel: 0.01 });
  for (let i = 0; i < 7; i++) m.box('dark.magRib', 'mag', [w(20.6), y(350 + i * 10.5), z(454 - i * 1.2)], [w(0.7), w(2.4), w(25)], { ...dark, mirrorTo: 'mag' });
  m.loft('poly.pistolGrip', 'root', [
    { y: y(343), w: w(36) / 2, d: w(62) / 2, z: z(574) }, { y: y(380), w: w(33) / 2, d: w(52) / 2, z: z(590) }, { y: y(409), w: w(31) / 2, d: w(46) / 2, z: z(600) },
  ], { ...poly2, n: 8 });
  m.box('rubber.gripBackstrap', 'root', [0, y(375), z(606)], [w(11), hh(350, 400), w(2)], { color: RUBBER, rough: 0.9 });

  // ---- chassis stock: the neck, the body with its side panels and adjustment knobs, the cheek riser and the butt pad
  m.limb('poly.stockNeck', 'root', { from: [0, cy(289, 316), z(612)], to: [0, cy(289, 316), z(692)], r0: w(14.5), r1: w(14.5), flat: 0.9, n: 10, ...poly });
  m.loft('poly.stockBody', 'root', [
    { y: y(284), w: w(36) / 2, d: w(128) / 2, z: z(741) }, { y: y(340), w: w(37) / 2, d: w(120) / 2, z: z(745) },
    { y: y(372), w: w(36) / 2, d: w(110) / 2, z: z(751) }, { y: y(378), w: w(33) / 2, d: w(104) / 2, z: z(754) },
  ], { ...poly, n: 8 });
  m.box('poly.cheekRiser', 'root', [0, cy(274, 286), cz(700, 772)], [w(30) / 2, hh(274, 286), hl(700, 772)], { ...poly2, bevel: 0.008 });
  m.box('dark.stockPanel', 'root', [w(18.4), cy(300, 345), cz(692, 762)], [w(0.8), hh(300, 345), hl(692, 762)], { ...dark, mirrorTo: 'root' });
  m.limb('steel.stockKnob', 'root', { from: [w(19.4), y(338), z(712)], to: [w(24), y(338), z(712)], r0: w(5), r1: w(5), n: 8, capTo: true, mirrorTo: 'root', ...steel2 });
  m.box('rubber.buttPad', 'root', [0, cy(285, 377), z(806)], [w(34.6) / 2, hh(285, 377), w(4)], { color: RUBBER, rough: 0.95, bevel: 0.01 });

  return { name: 'lowpoly-marksman', joints: m.joints, parts: m.parts };
}
