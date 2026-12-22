// GPU time per render/compute pass, by label, without touching the engine: patches GPUCommandEncoder to add timestamp writes to every
// pass, resolves them before each submit and averages over `frames` frames. Run it in a page with the engine started and a
// `timestamp-query` capable adapter:
//   node tools/idev.mjs eval "$(cat tools/pass-profile.js)" --page examples/crowd.html --wait 3000
// (edit SETUP below, or paste your own scene set-up first). Result: { passes: [{ label, ms, count }...] } sorted by cost per frame.
(async () => {
  const e = (window.__example && __example.engine) || window.__engine;
  const dev = e.device;
  if (!dev.features.has('timestamp-query')) return JSON.stringify({ error: 'timestamp-query not available' });
  const MAXP = 64, frames = 60;
  const qs = dev.createQuerySet({ type: 'timestamp', count: MAXP * 2 });
  const resolve = dev.createBuffer({ size: MAXP * 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
  const read = dev.createBuffer({ size: MAXP * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const sums = new Map(); let nFrames = 0, labels = [], busy = false;
  const encProto = GPUCommandEncoder.prototype;
  const origC = encProto.beginComputePass, origR = encProto.beginRenderPass, origF = encProto.finish;
  const wrap = (orig, kind) => function (desc = {}) {
    if (this.__n === undefined) { this.__n = 0; this.__labels = []; }
    if (this.__n < MAXP && !desc.timestampWrites) {
      desc = { ...desc, timestampWrites: { querySet: qs, beginningOfPassWriteIndex: this.__n * 2, endOfPassWriteIndex: this.__n * 2 + 1 } };
      this.__labels.push(kind + ':' + (desc.label || '?')); this.__n++;
    }
    return orig.call(this, desc);
  };
  encProto.beginComputePass = wrap(origC, 'c'); encProto.beginRenderPass = wrap(origR, 'r');
  let pending = null;
  encProto.finish = function (d) {
    if (this.__n && !busy) {
      this.resolveQuerySet(qs, 0, this.__n * 2, resolve, 0);
      this.copyBufferToBuffer(resolve, 0, read, 0, this.__n * 16);
      pending = { n: this.__n, labels: this.__labels };
    }
    return origF.call(this, d);
  };
  const origSubmit = dev.queue.submit.bind(dev.queue);
  dev.queue.submit = (cbs) => {
    origSubmit(cbs);
    const p = pending; pending = null;
    if (p && !busy && nFrames < frames) {
      busy = true;
      read.mapAsync(GPUMapMode.READ).then(() => {
        const t = new BigUint64Array(read.getMappedRange().slice(0, p.n * 16));
        read.unmap();
        for (let i = 0; i < p.n; i++) { const ms = Number(t[i * 2 + 1] - t[i * 2]) / 1e6; const k = p.labels[i]; const s = sums.get(k) || { ms: 0, count: 0 }; s.ms += ms; s.count++; sums.set(k, s); }
        nFrames++; busy = false;
      });
    }
  };
  const t0 = performance.now();
  while (nFrames < frames && performance.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 50));
  encProto.beginComputePass = origC; encProto.beginRenderPass = origR; encProto.finish = origF; dev.queue.submit = origSubmit;
  const passes = [...sums.entries()].map(([label, s]) => ({ label, msPerFrame: +(s.ms / Math.max(1, nFrames)).toFixed(3), runsPerFrame: +(s.count / Math.max(1, nFrames)).toFixed(2) })).sort((a, b) => b.msPerFrame - a.msPerFrame);
  return JSON.stringify({ frames: nFrames, totalGpuMs: +passes.reduce((a, p) => a + p.msPerFrame, 0).toFixed(2), passes: passes.slice(0, 14) });
})()
