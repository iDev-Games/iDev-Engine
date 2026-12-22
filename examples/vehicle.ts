import { Engine, Material, Mesh, Vehicle, boxGeometry } from '../src/index';

// A drivable car made only of rigid bodies and hinge motors: a chassis, four wheels, steering knuckles. Drive it over hills, a ramp and a
// wall of crates. Click = an explosion that throws the crates and the car. W/S or Up/Down = throttle / reverse, A/D or Left/Right = steer, Space = brake, R = put it back.
async function main() {
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const engine = await Engine.create(canvas);
  const physics = engine.enablePhysics();
  const terrain = engine.addTerrain({ size: 256, height: 12, seed: 3, ridge: 0.2, origin: [0, 0] });
  terrain.flatten(128, 128, 30, terrain.heightAt(128, 128), 1);       // a flat proving ground in the middle
  terrain.refresh();
  const gy = terrain.heightAt(128, 128);

  // a ramp (static box tilted 15 degrees) and a wall of crates to crash through
  const wood = new Material({ color: 0xb08a55, roughness: 0.85 });
  const ramp = new Mesh(boxGeometry(14, 0.8, 22), new Material({ color: 0x6d7076, roughness: 0.7 }));
  const a = -0.26;
  ramp.position = [128, gy + 1.5, 160]; ramp.quaternion = [Math.sin(a / 2), 0, 0, Math.cos(a / 2)];
  engine.scene.add(ramp); physics.addMesh(ramp, { mass: 0 });
  for (let y = 0; y < 4; y++) for (let x = 0; x < 6; x++) {
    const c = new Mesh(boxGeometry(2, 2, 2), wood); c.position = [112 + x * 2.05, gy + 1 + y * 2.02, 100]; engine.scene.add(c);
    physics.addMesh(c, { mass: 1.2, friction: 0.6 });
  }

  const spawn = () => ({ position: [128, gy + 1.3, 124] as [number, number, number], heading: 0 });
  let car = new Vehicle(physics, engine.scene, spawn());

  // HUD (engine.ui, an HTML overlay), a label that follows the crate wall, and sound (engine.audio: procedural, starts on the first key press)
  const ui = engine.ui, audio = engine.audio;
  const speedo = ui.text('0 km/h', { anchor: 'bottom-right', x: 22, y: 38, size: 34, bold: true });
  const speedBar = ui.bar({ anchor: 'bottom-right', x: 22, y: 20, width: 190, height: 10, color: '#ffd66b', value: 0 });
  ui.label([112 + 6, gy + 9, 100], 'Crates', { size: 14 });

  // click anywhere on the ground: one explosion for the whole world (engine.explode also shoves the car and the crates)
  engine.camera.onClick = (px, py) => {
    const hit = engine.pickMesh(px, py);
    if (hit) { engine.explode(hit.point[0], hit.point[1], hit.point[2], 7, 130); engine.effects.explosion([hit.point[0], hit.point[1] + 1, hit.point[2]], 7); ui.floatText([hit.point[0], hit.point[1] + 4, hit.point[2]], 'BOOM!', { size: 30 }); }
  };

  const keys = new Set<string>();
  window.addEventListener('keydown', (e) => {
    keys.add(e.key.toLowerCase());
    if (e.key.toLowerCase() === 'r') { car.dispose(engine.scene); car = new Vehicle(physics, engine.scene, spawn()); (window as any).__example.car = car; }
    if (e.key === ' ' || e.key.startsWith('Arrow')) e.preventDefault();
  });
  window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
  const down = (...k: string[]) => k.some((x) => keys.has(x));

  engine.onFrame(() => {
    const kmh = Math.abs(car.speed) * 0.5 * 3.6;
    speedo.set(Math.round(kmh) + ' km/h'); speedBar.value = Math.abs(car.speed) / 45;
    audio.setEngine(Math.abs(car.speed) / 45, (down('w', 'arrowup') || down('s', 'arrowdown')) ? 1 : 0.1);
    car.drive((down('w', 'arrowup') ? 1 : 0) - (down('s', 'arrowdown') ? 1 : 0), (down('d', 'arrowright') ? 1 : 0) - (down('a', 'arrowleft') ? 1 : 0), down(' ') ? 1 : 0);
    // chase camera: sit behind the car, smoothly
    const p = car.chassis.position, q = car.chassis.quaternion;
    const fx = 2 * (q[0] * q[2] + q[3] * q[1]), fz = 1 - 2 * (q[0] * q[0] + q[1] * q[1]);
    const want = Math.atan2(fx, fz) + Math.PI;
    let d = want - engine.camera.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
    engine.camera.yaw += d * 0.06;
    engine.camera.target = [p[0], p[1] + 1.5, p[2]];
    engine.camera.distance = 26; engine.camera.pitch = 0.32;
  });

  engine.start();
  (window as unknown as { __started: boolean }).__started = true;
  (window as unknown as { __example: unknown }).__example = { engine, terrain, physics, car, keys };
}

main().catch((e) => {
  document.getElementById('idev-loading')?.remove();
  const el = document.getElementById('err')!;
  el.style.display = 'grid';
  el.textContent = String(e?.message ?? e);
});
