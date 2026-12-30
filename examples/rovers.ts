import {
  Engine, GroundMarkers, Group, InstancedMesh, Material, Mesh, Selection, StrategyCamera,
  boxGeometry, cylinderGeometry, formation, type GroundMarker,
} from '../src/index';

// ORE RUN: a small whole strategy game. Box-select your mining rovers and right-click a crystal field: they dig a load, haul it home and go back for more. Dust slows them.
// It shows the strategy kit: the top-down camera, selection and orders, rings, order lines, zones and painted decals draped on the hills, and a bot that plays it (`__example.test()`).
//
// Left click / drag select, right click order, F all rovers, H home, WASD / arrows / screen edge pan, Q / E turn, wheel zoom, Esc pause.
// Gamepad: left stick moves the view, A picks the rover under the reticle, Y all, X order there, B clear.

const SIZE = 192, MID = SIZE / 2, ROVERS = 6, QUOTA = 24, SHIFT = 120;
const DUST: [number, number, number][] = [[70, 112, 13], [126, 82, 11], [118, 124, 9]];                       // x, z, radius
const FIELDS: [number, number][] = [[52, 62], [140, 58], [62, 142], [144, 134], [96, 40], [40, 102]];

type Job = { kind: 'idle' } | { kind: 'move'; x: number; z: number } | { kind: 'mine'; field: Field; dug: number } | { kind: 'haul'; field: Field };
interface Field { x: number; z: number; left: number; crystals: Mesh[]; zone: GroundMarker }
interface Rover { x: number; z: number; heading: number; job: Job; cargo: boolean; body: Group; load: Mesh; wheels: Mesh[]; ring: GroundMarker; line: GroundMarker & { setPoints(p: readonly [number, number][]): void } }

/** A soft-edged picture for the ground, made in code. */
function picture(size: number, pixel: (u: number, v: number) => [number, number, number, number]): Uint8Array {
  const px = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) px.set(pixel((x + 0.5) / size * 2 - 1, (y + 0.5) / size * 2 - 1), (y * size + x) * 4);
  return px;
}

async function main() {
  const engine = await Engine.create(document.getElementById('c') as HTMLCanvasElement, { particles: false });
  const input = engine.input, ui = engine.ui, audio = engine.audio;
  engine.renderer.taa = true;

  // lod: false, so the draped markers lie on exactly the ground that is drawn
  const terrain = engine.addTerrain({ size: SIZE, height: 11, seed: 7, scale: 0.8, ridge: 0.15, lod: false, sandLevel: 0,
    palette: { grass: 0x8a6448, grass2: 0x9c7452, dirt: 0x6e4c38, rock: 0x6c5a54, snow: 0x8a7468 } });
  terrain.flatten(MID, MID, 16, terrain.heightAt(MID, MID), 0.6);
  terrain.refresh();
  const ground = terrain.ground;

  const camera = new StrategyCamera(engine, { ground, bounds: [48, 48, SIZE - 48, SIZE - 48], target: [MID, MID], distance: 62, zoomRange: [25, 95] });
  const marks = new GroundMarkers(engine, { ground });

  // ---------------------------------------------------------------------------------------------------------------- the map
  marks.disc(MID, MID, 9, { color: 0x3fa8ff, opacity: 0.16 });
  marks.ring(MID, MID, 9, { color: 0x6cc4ff, width: 0.35 });
  marks.image(MID, MID, 9, 9, picture(64, (u, v) => {                                                          // a painted landing cross
    const bar = (Math.abs(u) < 0.17 && Math.abs(v) < 0.75) || (Math.abs(v) < 0.17 && Math.abs(u) < 0.75);
    return [235, 235, 225, bar ? 220 : 0];
  }), { size: 64 });
  for (const [x, z, r] of DUST) {
    marks.image(x, z, r * 2.3, r * 2.3, picture(96, (u, v) => {                                                // drifts: a ragged edge and ripples
      const d = Math.hypot(u, v) * (1 + 0.14 * Math.sin(Math.atan2(v, u) * 5 + x)), ripple = 0.5 + 0.5 * Math.sin((u * 2 + v) * 14 + Math.sin(u * 7) * 2);
      return [206 + ripple * 30, 172 + ripple * 28, 122 + ripple * 24, 225 * Math.min(1, Math.max(0, (1 - d) * 3.2))];
    }), { size: 96 });
  }

  const hull = new Material({ color: 0xe8b830, roughness: 0.55, metalness: 0.3 }), dark = new Material({ color: 0x23262c, roughness: 0.8 }),
    glass = new Material({ color: 0x6fd8ff, roughness: 0.2, emissive: 0x2a8ab0, emissiveIntensity: 0.5 }), ore = new Material({ color: 0x5ef0c8, roughness: 0.25, emissive: 0x1a9a78, emissiveIntensity: 0.9 }),
    steel = new Material({ color: 0x8a93a2, roughness: 0.45, metalness: 0.8 });

  // the depot: a silo and two tanks beside the landing cross
  const depot = (g: ReturnType<typeof boxGeometry>, m: Material, x: number, y: number, z: number) => { const e = new Mesh(g, m); e.position = [MID + x, ground(MID + x, MID + z) + y, MID + z]; engine.scene.add(e); };
  depot(cylinderGeometry(2, 2, 7, 20), steel, -11, 3.5, -4);
  depot(cylinderGeometry(0.2, 2, 2, 20), hull, -11, 8, -4);
  depot(boxGeometry(4, 2.6, 5), steel, -11, 1.3, 3);

  const shard = cylinderGeometry(0, 0.7, 3, 5);
  const fields: Field[] = FIELDS.map(([x, z], f) => {
    const crystals = Array.from({ length: 6 }, (_, i) => {
      const a = i * 2.4 + f, r = i ? 1.2 + (i % 3) * 0.6 : 0, cx = x + Math.cos(a) * r, cz = z + Math.sin(a) * r, m = new Mesh(shard, ore);
      m.position = [cx, ground(cx, cz) + 1.1, cz];
      m.setEuler(Math.sin(a) * 0.35 * (i ? 1 : 0), a, Math.cos(a) * 0.35 * (i ? 1 : 0));
      engine.scene.add(m);
      return m;
    });
    return { x, z, left: 6, crystals, zone: marks.ring(x, z, 4.6, { color: 0x3fe0b0, width: 0.25, opacity: 0.55 }) };
  });

  // rocks strewn about (one instanced draw)
  const rocks = new InstancedMesh(boxGeometry(1, 1, 1), new Material({ color: 0x5c4a44, roughness: 0.95 }), 160);
  engine.seed(5);
  for (let i = 0; i < 160; i++) {
    const x = 16 + engine.random() * (SIZE - 32), z = 16 + engine.random() * (SIZE - 32), s = 0.4 + engine.random() * engine.random() * 2;
    const clear = Math.hypot(x - MID, z - MID) > 18 && FIELDS.every(([fx, fz]) => Math.hypot(x - fx, z - fz) > 7);
    const a = engine.random() * 3;
    rocks.setTRSAt(i, [x, ground(x, z) + (clear ? s * 0.2 : -20), z], [Math.sin(a) * 0.3, Math.sin(a * 2) * 0.6, 0, 0.74], [s, s * 0.7, s * 1.2]);
  }
  engine.scene.add(rocks);

  // ---------------------------------------------------------------------------------------------------------------- the rovers
  const tyre = cylinderGeometry(0.55, 0.55, 0.45, 12);
  const rovers: Rover[] = formation(ROVERS, MID, MID - 1, 4.2).map(([x, z]) => {
    const body = new Group();
    const add = (g: ReturnType<typeof boxGeometry>, m: Material, px: number, py: number, pz: number) => { const e = new Mesh(g, m); e.position = [px, py, pz]; body.add(e); return e; };
    add(boxGeometry(1.9, 0.7, 3), hull, 0, 1, 0);
    add(boxGeometry(1.5, 0.8, 1), glass, 0, 1.7, 0.85);
    add(boxGeometry(0.12, 1.5, 0.12), steel, -0.7, 2.1, -1.2);
    const load = add(cylinderGeometry(0, 0.75, 1.3, 5), ore, 0, 1.95, -0.6);
    load.visible = false;
    const wheels = [-1.15, 1.15].flatMap((wx) => [-1.05, 0, 1.05].map((wz) => { const w = add(tyre, dark, wx, 0.55, wz); w.setEuler(0, 0, Math.PI / 2); return w; }));
    engine.scene.add(body);
    const ring = marks.ring(x, z, 2.3, { color: 0x7cff9a, width: 0.3 });
    ring.visible = false;
    const line = marks.path([[x, z], [x, z + 1]], { color: 0x7cff9a, width: 0.28, arrow: true, opacity: 0.55 });
    line.visible = false;
    return { x, z, heading: 0, job: { kind: 'idle' }, cargo: false, body, load, wheels, ring, line };
  });

  let score = 0, time = SHIFT, over = false, menu: { remove(): void } | null = null;
  const selection = new Selection<Rover>(engine, {
    camera, items: () => rovers, position: (r) => [r.x, ground(r.x, r.z) + 1.2, r.z], pickRadius: 30,
    onOrder: (chosen, p) => order(chosen, p[0], p[2]),
  });
  const flash = marks.ring(0, 0, 2, { color: 0xffffff, width: 0.3 });
  let flashFor = 0;
  flash.visible = false;

  /** Right click: on a crystal field = mine it, near the depot = come home, anywhere else = drive there in formation. */
  function order(chosen: Rover[], x: number, z: number) {
    if (over) return;
    const field = fields.find((f) => f.left > 0 && Math.hypot(f.x - x, f.z - z) < 6);
    if (field) for (const r of chosen) r.job = r.cargo ? { kind: 'haul', field } : { kind: 'mine', field, dug: 0 };
    else formation(chosen.length, x, z, 4).forEach(([tx, tz], i) => { chosen[i].job = { kind: 'move', x: tx, z: tz }; });
    flash.move(field ? field.x : x, field ? field.z : z);
    flashFor = 0.8;
    audio.click();
  }

  /** Where a rover is heading, or null when it stands. */
  function goal(r: Rover): [number, number] | null {
    const j = r.job;
    if (j.kind === 'move') return [j.x, j.z];
    if (j.kind === 'haul') return [MID, MID];
    if (j.kind === 'mine') { const a = rovers.indexOf(r) * 1.05; return [j.field.x + Math.cos(a) * 3.6, j.field.z + Math.sin(a) * 3.6]; }
    return null;
  }

  function drive(r: Rover, dt: number) {
    const to = goal(r), j = r.job;
    let speed = 0;
    if (to) {
      const dx = to[0] - r.x, dz = to[1] - r.z, d = Math.hypot(dx, dz), arrive = j.kind === 'haul' ? 7 : 0.8;
      if (d > arrive) {
        const turn = Math.atan2(dx, dz) - r.heading, off = Math.atan2(Math.sin(turn), Math.cos(turn));
        r.heading += Math.max(-4 * dt, Math.min(4 * dt, off));
        const dust = DUST.some(([x, z, rad]) => Math.hypot(r.x - x, r.z - z) < rad);
        speed = (dust ? 4 : 10) * Math.max(0.15, Math.cos(off)) * Math.min(1, d / 2);
        r.x += Math.sin(r.heading) * speed * dt; r.z += Math.cos(r.heading) * speed * dt;
      } else if (j.kind === 'move') r.job = { kind: 'idle' };
      else if (j.kind === 'haul') {                                                       // home: unload, and back for more
        r.cargo = false; score++; audio.impact(3, 1, [r.x, ground(r.x, r.z), r.z]);
        r.job = j.field.left > 0 ? { kind: 'mine', field: j.field, dug: 0 } : { kind: 'idle' };
      } else if (j.kind === 'mine') {
        if (j.field.left <= 0) r.job = { kind: 'idle' };
        else if ((j.dug += dt) > 2) {                                                     // one load: a crystal goes
          j.field.left--; r.cargo = true; j.field.crystals[j.field.left].visible = false; j.field.zone.visible = j.field.left > 0;
          r.job = { kind: 'haul', field: j.field };
          audio.click();
        }
      }
    }
    // do not drive through each other
    for (const o of rovers) {
      if (o === r) continue;
      const dx = r.x - o.x, dz = r.z - o.z, d = Math.hypot(dx, dz);
      if (d > 0 && d < 2.8) { const push = (2.8 - d) * Math.min(1, dt * 6) * 0.5; r.x += dx / d * push; r.z += dz / d * push; }
    }
    // sit on the slope: pitch and roll from the ground under the wheels
    const s = Math.sin(r.heading), c = Math.cos(r.heading), pitch = -Math.atan2(ground(r.x + s * 1.4, r.z + c * 1.4) - ground(r.x - s * 1.4, r.z - c * 1.4), 2.8),
      roll = Math.atan2(ground(r.x + c, r.z - s) - ground(r.x - c, r.z + s), 2);
    r.body.position = [r.x, ground(r.x, r.z), r.z];
    r.body.setEuler(pitch, r.heading, roll);
    r.load.visible = r.cargo;
    for (const w of r.wheels) w.position = [w.position[0], 0.55 + Math.sin(time * 23 + w.position[2] * 3 + r.x) * 0.03 * Math.min(1, speed / 4), w.position[2]];
  }

  // ---------------------------------------------------------------------------------------------------------------- HUD, menus, frame
  const loads = ui.text('', { anchor: 'top-left', bold: true }), clock = ui.text('', { anchor: 'top', y: 16, bold: true });
  ui.text('Drag to select · right click a crystal field · F all · H home · Q / E turn · wheel zoom', { anchor: 'bottom', y: 12, size: 14, color: '#f2e6da' });
  input.bind('rts.all', 'f', 'pad:y'); input.bind('rts.home', 'h'); input.bind('rts.pick', 'pad:a'); input.bind('rts.order', 'pad:x'); input.bind('rts.clear', 'pad:b'); input.bind('pause', 'escape', 'p', 'pad:start');
  const reticle = marks.ring(MID, MID, 1.6, { color: 0xffffff, width: 0.2 });

  const closeMenu = () => { menu?.remove(); menu = null; engine.paused = false; };
  const again = { label: 'Start again', onClick: () => location.reload() };
  function end(title: string) {
    over = true;
    menu?.remove();
    menu = ui.menu(`${title} ${score} of ${QUOTA} loads.`, [again]);
  }

  engine.onFrame((dt) => {
    if (input.pressed('pause') && !ui.menuOpen && !over) { engine.paused = true; menu = ui.menu('Paused', [{ label: 'Resume', onClick: closeMenu }, again], { onBack: closeMenu }); }
    reticle.visible = input.gamepad;
    reticle.move(camera.target[0], camera.target[1]);
    if (engine.paused) return;
    if (!ui.menuOpen) {
      const cx = engine.canvas.clientWidth / 2, cy = engine.canvas.clientHeight / 2;
      if (input.pressed('rts.all')) selection.select(rovers);
      if (input.pressed('rts.home')) camera.focus(MID, MID);
      if (input.pressed('rts.pick')) selection.clickAt(cx, cy, true);
      if (input.pressed('rts.clear')) selection.clear();
      if (input.pressed('rts.order') && selection.selected.length) order(selection.selected, camera.target[0], camera.target[1]);
    }
    if (!over) {
      time -= dt;
      for (const r of rovers) drive(r, dt);
      if (score >= QUOTA) { audio.win(); end('Quota met!'); }
      else if (time <= 0) { audio.lose(); end('Shift over.'); }
    }
    for (const r of rovers) {
      const chosen = selection.has(r), to = chosen ? goal(r) : null, far = !!to && Math.hypot(to[0] - r.x, to[1] - r.z) > 5;
      r.ring.visible = chosen;
      if (chosen) r.ring.move(r.x, r.z);
      r.line.visible = far;
      if (far) r.line.setPoints([[r.x, r.z], to!]);
    }
    flashFor -= dt;
    flash.visible = flashFor > 0;
    flash.opacity = Math.max(0, Math.min(0.9, flashFor * 2));
    const idle = rovers.filter((r) => r.job.kind === 'idle').length;
    loads.set(`Ore ${score} / ${QUOTA}${idle ? ` · ${idle} idle` : ''}`);
    clock.set(`${Math.floor(Math.max(0, time) / 60)}:${String(Math.floor(Math.max(0, time) % 60)).padStart(2, '0')}`);
  });

  engine.start();
  const w = window as unknown as { __started: boolean; __example: unknown };
  w.__started = true;
  w.__example = {
    engine, camera, selection, marks, rovers, fields, order,
    get score() { return score; },
    get over() { return over; },
    /** A bot plays: selects every rover and sends each idle one to the nearest field with ore, by clicking where it is on screen. */
    test: (seconds = 30) => engine.autoplay({
      seconds,
      bot: (_t, step) => {
        if (step % 30) return;
        const w2 = engine.canvas.clientWidth, h = engine.canvas.clientHeight;
        rovers.forEach((r, i) => {
          if (r.job.kind !== 'idle') return;
          const open = fields.filter((f) => f.left > 0).sort((a, b) => Math.hypot(a.x - MID, a.z - MID) - Math.hypot(b.x - MID, b.z - MID)), f = open[i % Math.min(2, open.length)];
          if (!f) return;
          const s = camera.project(r.x, ground(r.x, r.z) + 1.2, r.z);
          if (s && s[0] > 0 && s[0] < w2 && s[1] > 0 && s[1] < h) selection.clickAt(s[0], s[1]); else selection.select([r]);
          order(selection.selected, f.x, f.z);
        });
        selection.select(rovers);
      },
      probe: () => ({ score, time: +time.toFixed(2), x: +rovers[0].x.toFixed(2) }),
    }),
  };
}
main().catch((e) => { document.getElementById('err')!.textContent = String(e?.stack ?? e); });
