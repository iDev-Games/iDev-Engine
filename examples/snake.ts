import {
  Engine, FollowCamera, InstancedMesh, Material, boxGeometry, boxSlots, loadGame, saveGame,
  type Song,
} from '../src/index';

// SNAKE, in 3D: a small whole game. Eat a clump of blocks and those very blocks become your next segment. It shows particle ownership (one part per segment, blocks turning
// with it, a colour per slot, filled in order), a follow camera, music that grows, a gamepad pause menu, volumes, a saved best and a bot that plays it (`__example.test()`).
//
// A / D or arrows / left stick steer, Space (pad A) sprint, Esc / P pause.

const SONG: Song = {
  bpm: 112, root: 57, scale: 'pentatonic', chords: [0, 3, 1, 4],
  tracks: [
    { voice: 'pad', pattern: 'c---------------', volume: 0.8 },
    { voice: 'bass', pattern: 'x..x..x.x..x..5.', from: 0.15 },
    { voice: 'kick', pattern: 'x...x...x...x...', from: 0.3 },
    { voice: 'hat', pattern: '..x...x...x...x.', from: 0.45 },
    { voice: 'pluck', pattern: '1.3.5...3.5.8...', from: 0.6, volume: 0.7 },
    { voice: 'snare', pattern: '....x.......x...', from: 0.75 },
  ],
};

const MID = 64, HALF = 36;       // the arena: a square of side 2 x HALF round (MID, MID)
const GAP = 2.15;                // cells between segment centres
const MAX = 64;                  // segments: an owner can have 64 parts
const PER = 8;                   // blocks in a segment (2 x 2 x 2)

async function main() {
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const engine = await Engine.create(canvas, { maxParticles: 20_000 });
  const world = engine.world, input = engine.input, ui = engine.ui, audio = engine.audio;
  world.initEmptySolid(20_000);
  world.rigid.enabled = false;
  engine.camera.inputEnabled = false;
  input.bind('pause', 'escape', 'p', 'pad:start');

  const settings = loadGame('snake-settings', { music: 0.7, sfx: 0.9 });
  audio.setVolume('music', settings.music); audio.setVolume('sfx', settings.sfx);
  const music = audio.playSong(SONG, { volume: 0.5 });
  const best = loadGame('snake-best', 0);

  // the edge of the arena
  const posts = new InstancedMesh(boxGeometry(1, 3, 1), new Material({ color: 0x3a4658, roughness: 0.7 }), 4 * HALF);
  for (let i = 0; i < HALF; i++) {
    const t = -HALF + i * 2;
    [[MID + t, MID - HALF - 1], [MID + HALF + 1, MID + t], [MID - t, MID + HALF + 1], [MID - HALF - 1, MID - t]].forEach(([x, z], side) => posts.setTRSAt(i * 4 + side, [x, 1.5, z], [0, 0, 0, 1], [1, 1, 1]));
  }
  engine.scene.add(posts);

  // ---------------------------------------------------------------------------------------------------------------- the snake: one owner, one part per segment
  const slots: number[] = [], colors: number[] = [];
  for (let seg = 0; seg < MAX; seg++) {
    slots.push(...boxSlots(2, 2, 2, seg));
    for (let k = 0; k < PER; k++) colors.push(seg === 0 ? 0xffd23c : seg % 2 ? 0x2f9e58 : 0x56c878);   // a block takes the colour of the place it goes to
  }
  const snake = world.ownership.create({ slots: Float32Array.from(slots), colors, inOrder: true, solid: false, speed: 55, snap: 40 });
  const START_LENGTH = 3;
  snake.setCapacity(START_LENGTH * PER);
  const cells = (cx: number, cz: number) => ({
    x: Int32Array.from({ length: PER }, (_, i) => cx + (i & 1)), y: Int32Array.from({ length: PER }, (_, i) => (i >> 2) & 1), z: Int32Array.from({ length: PER }, (_, i) => cz + ((i >> 1) & 1)), count: PER,
  });
  const starting: number[] = [];
  for (let s = 0; s < START_LENGTH; s++) starting.push(...world.addBody(cells(MID - 1, MID - 14 - s * 3), {})!.ids);
  world.ownership.adopt(snake, starting);                                   // slot 0, 1, 2 ...: the head first

  const head = { x: MID, z: MID - 12, heading: 0 };
  const trail: [number, number][] = [];                                      // where the head has been, newest first
  for (let i = 0; i < 400; i++) trail.push([head.x, head.z - i * 0.25]);
  let length = START_LENGTH, dead = false, paused = false, deadFor = 0, over = false;
  const eyes = new InstancedMesh(boxGeometry(0.45, 0.45, 0.45), new Material({ color: 0x101418 }), 2);
  engine.scene.add(eyes);

  /** The point `distance` cells back along the trail, and the way the snake was going there. */
  function along(distance: number): { x: number; z: number; yaw: number } {
    let left = distance;
    for (let i = 1; i < trail.length; i++) {
      const [ax, az] = trail[i - 1], [bx, bz] = trail[i], d = Math.hypot(ax - bx, az - bz);
      if (left <= d) { const t = d > 0 ? left / d : 0; return { x: ax + (bx - ax) * t, z: az + (bz - az) * t, yaw: Math.atan2(ax - bx, az - bz) }; }
      left -= d;
    }
    const [x, z] = trail[trail.length - 1];
    return { x, z, yaw: 0 };
  }
  function moveParts(place: boolean) {
    for (let seg = 0; seg < MAX; seg++) {
      const p = along(Math.min(seg, length) * GAP);
      const q: [number, number, number, number] = [0, Math.sin(p.yaw / 2), 0, Math.cos(p.yaw / 2)];
      snake.setPart(seg, [p.x, 0, p.z], q);
    }
    if (place) { snake.place([head.x, 0, head.z]); moveParts(false); }        // first frame: no motion to carry
  }
  moveParts(true);

  // ---------------------------------------------------------------------------------------------------------------- food: a clump of blocks
  const food: { x: number; z: number }[] = [];
  const FOOD_COLORS = [0xff5a4a, 0x4ac8ff, 0xc86aff, 0xff9a2a];
  function dropFood() {
    for (let tries = 0; tries < 60; tries++) {
      const cx = Math.floor(MID - HALF + 6 + engine.random() * (HALF * 2 - 14)), cz = Math.floor(MID - HALF + 6 + engine.random() * (HALF * 2 - 14));
      const clear = Math.hypot(cx - head.x, cz - head.z) > 14 && food.every((f) => Math.hypot(f.x - cx - 1, f.z - cz - 1) > 8)
        && Array.from({ length: length }, (_, i) => along(i * GAP)).every((p) => Math.hypot(p.x - cx - 1, p.z - cz - 1) > 5);
      if (!clear) continue;
      world.addBody(cells(cx, cz), { asleep: true, color: FOOD_COLORS[Math.floor(engine.random() * FOOD_COLORS.length)] });
      food.push({ x: cx + 1, z: cz + 1 });
      return;
    }
  }
  engine.seed(Date.now() % 100000);
  for (let i = 0; i < 3; i++) dropFood();

  // ---------------------------------------------------------------------------------------------------------------- camera, HUD, menus
  const follow = new FollowCamera(engine.camera, { distance: 24, height: 3, pitch: 0.72, recentre: 0.01, stiffness: 9 });
  const score = ui.text('', { anchor: 'top-left', bold: true }), record = ui.text(best ? `Best ${best}` : '', { anchor: 'top', y: 16 });
  ui.text('A / D steer · Space sprint · Esc pause', { anchor: 'bottom', y: 12, size: 14, color: '#cfd8e6' });
  let menu: { remove(): void } | null = null;
  function closeMenu() { menu?.remove(); menu = null; paused = false; engine.paused = false; }
  function pause() {
    paused = true; engine.paused = true;
    const step = (k: 'music' | 'sfx') => { settings[k] = settings[k] >= 1 ? 0 : Math.round((settings[k] + 0.2) * 10) / 10; audio.setVolume(k, settings[k]); saveGame('snake-settings', settings); menu?.remove(); pause(); };
    menu = ui.menu('Paused', [
      { label: 'Resume', onClick: closeMenu },
      { label: `Music ${Math.round(settings.music * 100)}%`, onClick: () => step('music') },
      { label: `Effects ${Math.round(settings.sfx * 100)}%`, onClick: () => step('sfx') },
      { label: 'Start again', onClick: () => location.reload() },
    ], { onBack: closeMenu });
  }
  function end(title: string) {
    over = true;
    if (length - START_LENGTH > best) saveGame('snake-best', length - START_LENGTH);
    ui.menu(`${title} You ate ${length - START_LENGTH}.`, [{ label: 'Play again', onClick: () => location.reload() }]);
  }
  function die() {
    dead = true;
    world.ownership.release(snake, { center: [head.x, -2, head.z], outward: 14, velocity: [0, 8, 0], spread: 10 });   // back to loose blocks
    audio.lose(); music.intensity = 0;
  }

  engine.onFrame((dt) => {
    if (input.pressed('pause') && !ui.menuOpen && !over) pause();
    if (paused) return;
    if (dead) { deadFor += dt; if (deadFor > 1.6 && !over) end('Ouch.'); }
    else {
      const eaten = length - START_LENGTH;
      const speed = (10 + Math.min(6, eaten * 0.25)) * (input.down('jump') && !ui.menuOpen ? 1.6 : 1);
      if (!ui.menuOpen) head.heading -= input.axis('move.x') * 2.8 * dt;
      head.x += Math.sin(head.heading) * speed * dt; head.z += Math.cos(head.heading) * speed * dt;
      trail.unshift([head.x, head.z]);
      // keep only as much trail as the longest snake needs
      let kept = 0, total = 0;
      for (let i = 1; i < trail.length && total < (length + 3) * GAP; i++) { total += Math.hypot(trail[i][0] - trail[i - 1][0], trail[i][1] - trail[i - 1][1]); kept = i; }
      if (total >= (length + 3) * GAP) trail.length = kept + 1;
      moveParts(false);

      // eat: the clump's own blocks fly into the new tail slots
      for (let i = food.length - 1; i >= 0; i--) {
        const f = food[i];
        if (Math.hypot(f.x - head.x, f.z - head.z) > 2.6 || length >= MAX) continue;
        length++;
        snake.setCapacity(length * PER);
        world.ownership.claim(snake, { center: [f.x, 1, f.z], radius: 2.6, max: PER });
        food.splice(i, 1);
        audio.impact(6, 1, [head.x, 1, head.z]); audio.click();
        dropFood();
        if (length >= MAX) end('You filled every segment.');
      }
      if (Math.abs(head.x - MID) > HALF || Math.abs(head.z - MID) > HALF) die();
      else for (let seg = 4; seg < length; seg++) { const p = along(seg * GAP); if (Math.hypot(p.x - head.x, p.z - head.z) < 1.5) { die(); break; } }
      music.intensity = 0.1 + Math.min(0.9, (length - START_LENGTH) / 16);
    }
    const s = Math.sin(head.heading), c = Math.cos(head.heading);
    [-0.55, 0.55].forEach((side, i) => eyes.setTRSAt(i, [head.x + side * c + 0.7 * s, 2.15, head.z - side * s + 0.7 * c], [0, Math.sin(head.heading / 2), 0, Math.cos(head.heading / 2)], [1, 1, 1]));
    eyes.visible = !dead;
    score.set(`Length ${length}`);
    follow.update(dt, [head.x, 0, head.z], head.heading);
  });

  follow.yaw = head.heading;
  engine.start();
  const w = window as unknown as { __started: boolean; __example: unknown };
  w.__started = true;
  w.__example = {
    engine, world, snake, head, food, pause, closeMenu, record,
    get length() { return length; },
    get dead() { return dead; },
    /** A bot plays: steers for the nearest food and away from the walls. Stops at the first error, NaN or death. */
    test: (seconds = 20) => engine.autoplay({
      seconds,
      bot: () => {
        const f = [...food].sort((a, b) => Math.hypot(a.x - head.x, a.z - head.z) - Math.hypot(b.x - head.x, b.z - head.z))[0];
        if (!f) return;
        const d = Math.hypot(f.x - head.x, f.z - head.z), turn = Math.atan2(f.x - head.x, f.z - head.z) - head.heading;
        const off = Math.atan2(Math.sin(turn), Math.cos(turn));
        input.setAxis('move.x', d < 7 && Math.abs(off) > 1.2 ? 0 : Math.max(-1, Math.min(1, -off * 2.5)));   // too close and side on: go straight and come round
      },
      probe: () => ({ x: +head.x.toFixed(2), z: +head.z.toFixed(2), length, held: snake.count }),
      check: () => !dead || 'the snake died',
    }),
  };
}
main().catch((e) => { document.getElementById('err')!.textContent = String(e?.stack ?? e); });
