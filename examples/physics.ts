import { BallJoint, proceduralMaterial, CharacterController, DistanceJoint, Engine, FpsController, HingeJoint, Mesh, boxGeometry, cylinderGeometry, sphereGeometry } from '../src/index';

// Rigid-body physics for ordinary objects: crates stacked in a pyramid, a wrecking ball on a rope, a chain, a swinging door, and balls
// you shoot by clicking. Meshes follow their bodies; bodies sleep when they rest (the HUD shows how many are awake).
async function main() {
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const engine = await Engine.create(canvas);
  const physics = engine.enablePhysics();
  const scene = engine.scene;

  const crateMat = proceduralMaterial(engine.device, 'wood', { color: 0xd9a066 });
  const ballMat = proceduralMaterial(engine.device, 'paint', { color: 0x3f63cc });
  const ironMat = proceduralMaterial(engine.device, 'rust', { color: 0x8a8d92 });

  // a pyramid of crates
  const L = 7;
  for (let r = 0; r < L; r++) for (let c = 0; c < L - r; c++) {
    const m = new Mesh(boxGeometry(2, 2, 2), crateMat);
    m.position = [60 + (c - (L - r - 1) / 2) * 2.05, 1 + r * 2.0, 95];
    scene.add(m);
    physics.addMesh(m, { mass: 2, friction: 0.7 });
  }

  // a wrecking ball on a rope hanging from a beam: pull it back and let go
  const beam = new Mesh(boxGeometry(30, 1, 1), ironMat); beam.position = [60, 26, 52]; scene.add(beam);
  physics.addMesh(beam, { mass: 0 });
  const ball = new Mesh(sphereGeometry(2.6, 32, 20), ironMat); ball.position = [60 + 17, 15.5, 52]; scene.add(ball);
  const ballBody = physics.addMesh(ball, { mass: 30, shape: 'sphere', canSleep: false });
  physics.addJoint(new DistanceJoint(ballBody, null, [0, 0, 0], [60, 26, 52], 20));
  // a low wall of crates in the ball's path
  for (let y = 0; y < 3; y++) for (let z = 0; z < 4; z++) {
    const m = new Mesh(boxGeometry(2, 2, 2), crateMat); m.position = [47, 1 + y * 2, 49 + z * 2.05]; scene.add(m);
    physics.addMesh(m, { mass: 2, friction: 0.7 });
  }

  // a chain of links (ball joints) hanging from a post
  let prev = physics.addMesh(Object.assign(new Mesh(boxGeometry(1, 1, 1), ironMat), { position: [30, 24, 60] }), { mass: 0 });
  scene.add(prev.mesh!);
  for (let i = 0; i < 9; i++) {
    const link = new Mesh(cylinderGeometry(0.45, 0.45, 1.6, 10), ironMat);
    link.position = [30, 22.4 - i * 1.7, 60];
    scene.add(link);
    const b = physics.addMesh(link, { mass: 0.5, shape: 'capsule', canSleep: false });
    physics.addJoint(new BallJoint(prev, b, [0, i === 0 ? -0.5 : -0.85, 0], [0, 0.85, 0]));
    prev = b;
  }
  const weight = new Mesh(sphereGeometry(1.8, 24, 16), ballMat); weight.position = [30, 22.4 - 9 * 1.7 - 1.5, 60]; scene.add(weight);
  const wb = physics.addMesh(weight, { mass: 6, shape: 'sphere', canSleep: false });
  physics.addJoint(new BallJoint(prev, wb, [0, -0.85, 0], [0, 1.8, 0]));

  // a door on a hinge
  const post = new Mesh(boxGeometry(1, 8, 1), ironMat); post.position = [90, 4, 60]; scene.add(post);
  const postB = physics.addMesh(post, { mass: 0 });
  const door = new Mesh(boxGeometry(8, 7.4, 0.5), crateMat); door.position = [94.5, 4.2, 60]; scene.add(door);
  const doorB = physics.addMesh(door, { mass: 4, canSleep: false });
  const hinge = physics.addJoint(new HingeJoint(postB, doorB, [0.5, 0, 0], [-4, 0, 0], [0, 1, 0], [0, 1, 0], [-1.75, 1.75]));   // swings 100 degrees either way
  void hinge;

  // a motor-driven paddle: a hinge motor spins it at 1.5 rad/s with limited torque, so crates that jam it stall it
  const axle = new Mesh(cylinderGeometry(0.6, 0.6, 5, 12), ironMat); axle.position = [70, 2.5, 66]; scene.add(axle);
  const axleB = physics.addMesh(axle, { mass: 0 });
  const paddle = new Mesh(boxGeometry(14, 1.2, 0.8), crateMat); paddle.position = [70, 2.5, 66]; scene.add(paddle);
  const paddleB = physics.addMesh(paddle, { mass: 6, canSleep: false });
  const motorHinge = physics.addJoint(new HingeJoint(paddleB, axleB, [0, 0, 0], [0, 0, 0], [0, 1, 0], [0, 1, 0]));
  motorHinge.motor = { speed: 1.5, maxTorque: 4000 };

  // shoot balls where you click
  engine.camera.onClick = (px, py) => {
    const ray = engine.camera.rayFromPixel(px, py);
    const s = new Mesh(sphereGeometry(1.1, 24, 16), ballMat);
    s.position = [ray.origin[0] + ray.dir[0] * 4, ray.origin[1] + ray.dir[1] * 4, ray.origin[2] + ray.dir[2] * 4];
    scene.add(s);
    const b = physics.addMesh(s, { mass: 8, shape: 'sphere', restitution: 0.3 });
    b.velocity = [ray.dir[0] * 90, ray.dir[1] * 90, ray.dir[2] * 90];
  };

  // an L-shaped compound body (one slab + one post welded together) and a few steps to climb
  const lMat = proceduralMaterial(engine.device, 'paint', { color: 0x8a5ad0 });
  const lSlab = new Mesh(boxGeometry(8, 1, 2), lMat), lPost = new Mesh(boxGeometry(2, 5, 2), lMat);
  scene.add(lSlab, lPost);
  const lBody = physics.addBody({ shape: { type: 'compound', children: [{ shape: { type: 'box', half: [4, 0.5, 1] } }, { shape: { type: 'box', half: [1, 2.5, 1] }, position: [3, 3, 0] }] }, mass: 12, position: [20, 10, 80], quaternion: [0.2, 0.3, 0.1, 0.92] });
  engine.onFrame(() => {                                              // the two meshes follow the one body
    const q = lBody.quaternion, rot = (v: [number, number, number]): [number, number, number] => {
      const tx = 2 * (q[1] * v[2] - q[2] * v[1]), ty = 2 * (q[2] * v[0] - q[0] * v[2]), tz = 2 * (q[0] * v[1] - q[1] * v[0]);
      return [v[0] + q[3] * tx + q[1] * tz - q[2] * ty, v[1] + q[3] * ty + q[2] * tx - q[0] * tz, v[2] + q[3] * tz + q[0] * ty - q[1] * tx];
    };
    for (const [m, off] of [[lSlab, [0, 0, 0]], [lPost, [3, 3, 0]]] as const) {
      const o = rot([off[0] - lBody.comShift[0], off[1] - lBody.comShift[1], off[2] - lBody.comShift[2]]);
      m.position = [lBody.position[0] + o[0], lBody.position[1] + o[1], lBody.position[2] + o[2]];
      m.quaternion = [...q] as [number, number, number, number];
    }
  });
  for (let i = 0; i < 4; i++) {
    const s = new Mesh(boxGeometry(8, 0.5 + i * 0.5, 6), crateMat); s.position = [28 + i * 8, (0.5 + i * 0.5) / 2, 50]; scene.add(s);
    physics.addMesh(s, { mass: 0 });
  }

  // walk around as a physics character (F): collides with everything above, steps up the stairs, pushes crates
  const hero = new CharacterController(physics, { position: [40, 0, 40] });
  const fps = new FpsController(canvas, engine.camera, (x, z) => [x, z], { enabled: false });
  fps.input = engine.input;                       // gamepad and on-screen touch controls drive the walk as well
  fps.character = hero;
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'f' && e.key !== 'F') return;
    if (fps.enabled) { fps.disable(); return; }
    hero.teleport([engine.camera.target[0] + 20, 5, engine.camera.target[2] - 20]);
    fps.yaw = engine.camera.yaw + Math.PI; fps.pitch = 0;
    fps.enable();
    void canvas.requestPointerLock();
  });
  document.addEventListener('pointerlockchange', () => { if (!document.pointerLockElement && fps.enabled) fps.disable(); });
  engine.onFrame((dt) => fps.update(dt));

  engine.camera.target = [62, 7, 80];
  engine.camera.distance = 80;
  engine.camera.pitch = 0.3;
  engine.camera.yaw = 0.4;
  const hud = document.getElementById('caption')!.querySelector('span');
  engine.onFrame(() => { if (hud && engine.status().frames % 20 === 0) hud.dataset.stats = `${physics.stats.awake} awake / ${physics.stats.bodies} bodies, ${physics.stats.ms.toFixed(1)} ms`; });

  engine.start();
  (window as unknown as { __started: boolean }).__started = true;
  (window as unknown as { __example: unknown }).__example = { engine, physics, ballBody, hero, fps, lBody };
}

main().catch((e) => {
  document.getElementById('idev-loading')?.remove();
  const el = document.getElementById('err')!;
  el.style.display = 'grid';
  el.textContent = String(e?.message ?? e);
});
