// What do many separate objects cost? Run: node tools/idev.mjs eval "$(cat tools/fixtures/objects-bench.js)" --page examples/scene.html
// Per case: milliseconds of CPU per frame (total, and inside the mesh pass: prepare / shadow casters / scene draws) and the wall time of a frame including the GPU.
(async () => {
  const I = await import('/src/index.ts');
  __example.engine.stop();
  const cases = {
    nothing: () => {},
    'instanced 5000 (the ceiling)': (e) => {
      const m = new I.InstancedMesh(I.boxGeometry(1, 1, 1), new I.Material({ color: 0x8a6a4a }), 5000);
      for (let i = 0; i < 5000; i++) m.setTRSAt(i, spot(i), [0, 0, 0, 1], [1, 1, 1]);
      e.scene.add(m);
    },
    '5000 meshes, one shape, one material': (e) => {
      const g = I.boxGeometry(1, 1, 1), mat = new I.Material({ color: 0x8a6a4a });
      for (let i = 0; i < 5000; i++) add(e, g, mat, i);
    },
    '5000 meshes, one shape, 20 materials': (e) => {
      const g = I.boxGeometry(1, 1, 1), mats = [...Array(20)].map((_, k) => new I.Material({ color: 0x405060 + k * 0x0a0703 }));
      for (let i = 0; i < 5000; i++) add(e, g, mats[i % 20], i);
    },
    '3000 meshes, each its own shape, 8 materials (a town)': (e) => {
      const mats = [...Array(8)].map((_, k) => new I.Material({ color: 0x605040 + k * 0x101008 }));
      for (let i = 0; i < 3000; i++) add(e, I.boxGeometry(0.6 + (i % 7) * 0.15, 0.6 + (i % 5) * 0.4, 0.6 + (i % 3) * 0.3), mats[i % 8], i);
    },
    'the same town, scene.merge()': (e) => {
      const mats = [...Array(8)].map((_, k) => new I.Material({ color: 0x605040 + k * 0x101008 })), town = new I.Group();
      for (let i = 0; i < 3000; i++) { const m = new I.Mesh(I.boxGeometry(0.6 + (i % 7) * 0.15, 0.6 + (i % 5) * 0.4, 0.6 + (i % 3) * 0.3), mats[i % 8]); m.position = spot(i); town.add(m); }
      e.scene.add(town);
      e.scene.merge(town);
    },
  };
  function spot(i) { return [34 + (i % 71) * 0.85, 0.6 + (i % 3) * 0.02, 20 + Math.floor(i / 71) * 0.85]; }
  function add(e, g, mat, i) { const m = new I.Mesh(g, mat); m.position = spot(i); e.scene.add(m); }

  const out = {};
  for (const [name, build] of Object.entries(cases)) {
    const cv = document.createElement('canvas');
    cv.style.cssText = 'position:fixed;left:0;top:0;width:960px;height:540px;z-index:99';
    document.body.appendChild(cv);
    const e = await I.Engine.create(cv, { particles: false });
    e.camera.inputEnabled = false;
    e.camera.override = { eye: [64, 45, 105], target: [64, 0, 50] };
    e.renderer.shadowFocus = { center: [64, 0, 55], radius: 50 };
    build(e);
    for (let i = 0; i < 20; i++) { e.step(1 / 60, 1); await e.device.queue.onSubmittedWorkDone(); }
    const mp = e.renderer.meshPass, t = { prepare: 0, drawShadow: 0, draw: 0 };
    if (mp) for (const k of Object.keys(t)) { const f = mp[k].bind(mp); mp[k] = (...a) => { const s = performance.now(); const r = f(...a); t[k] += performance.now() - s; return r; }; }
    const N = 60;
    let cpu = 0;
    const start = performance.now();
    for (let i = 0; i < N; i++) { const s = performance.now(); e.step(1 / 60, 1); cpu += performance.now() - s; await e.device.queue.onSubmittedWorkDone(); }
    const wall = (performance.now() - start) / N, r = (v) => Math.round((v / N) * 100) / 100;
    out[name] = { frame: Math.round(wall * 10) / 10, cpu: r(cpu), prepare: r(t.prepare), shadows: r(t.drawShadow), draws: r(t.draw), errors: e.status().gpuErrors.length };
    e.dispose();
    cv.remove();
  }
  return JSON.stringify(out);
})()
