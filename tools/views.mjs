/**
 * "Eyes" beyond one screenshot: three commands for looking at the engine over TIME, over PLACES and against a BUDGET.
 * Called by tools/idev.mjs (same browser, same JSON output); the page must be a world-like example that exposes `window.__example`.
 *
 *   node tools/idev.mjs timelapse --page examples/world.html [--times 6,8,12,15,17.7,19,21,0] [--weather 0] [--cols 4] [--tile 420] [--out ai-out/day.png]
 *       One contact sheet of the sky and light through the day (needs `__example.clock`, a DayNight). Prints the mean brightness of every frame and checks the order of
 *       things (noon brighter than dawn, midnight darkest): `ok` false means the cycle looks wrong, whatever the pretty picture says.
 *
 *   node tools/idev.mjs tour --page examples/world.html [--spots spots.json] [--save ai-out/tour-base] [--baseline ai-out/tour-base] [--threshold 0.5] [--cols 3] [--out ai-out/tour.png]
 *       Flies the camera to fixed places (default: car, vista, river, forest floor, road, sunset car, storm) and takes a picture of each, composed into one sheet. `--save` writes
 *       the pictures as a baseline; `--baseline` compares with one: it prints the percentage of pixels that changed per spot (over `--threshold` % = flagged) and writes a diff sheet.
 *       Spots are `{ name, eval }` where `eval` is JS run in the page before the picture (it may be async and may use `__example`).
 *
 *   node tools/idev.mjs budget --page examples/world.html [--limits tools/budgets.json] [--name world]
 *       Measures the frame (GPU milliseconds per pass when the adapter has timestamp queries, and frames per second) and compares with the limits file; `ok` false = over
 *       budget (exit code 3). Limits are for the HEADLESS GPU of the machine that wrote them: they catch regressions (a change that adds 5 ms), not absolute speed.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const shotB64 = async (send, jpeg = true) => (await send('Page.captureScreenshot', jpeg ? { format: 'jpeg', quality: 86 } : { format: 'png' })).data;

/** Compose images (base64) into a labelled grid inside the page; also returns each image's mean brightness 0..1. */
async function compose(evalJs, images, labels, cols, tile, type = 'jpeg') {
  const r = await evalJs(`(async()=>{
    const imgs=${JSON.stringify(images)},labels=${JSON.stringify(labels)},cols=${cols},tw=${tile},type=${JSON.stringify(type)};
    const load=(b)=>new Promise((res,rej)=>{const im=new Image();im.onload=()=>res(im);im.onerror=()=>rej(new Error('image'));im.src='data:image/'+type+';base64,'+b});
    const ims=await Promise.all(imgs.map(load));
    const th=Math.round(tw*ims[0].height/ims[0].width),rows=Math.ceil(ims.length/cols);
    const c=document.createElement('canvas');c.width=cols*tw;c.height=rows*th;const g=c.getContext('2d',{willReadFrequently:true});
    g.fillStyle='#111';g.fillRect(0,0,c.width,c.height);
    const luma=[];
    ims.forEach((im,i)=>{
      const x=(i%cols)*tw,y=Math.floor(i/cols)*th;g.drawImage(im,x,y,tw,th);
      const d=g.getImageData(x,y,tw,th).data;let s=0;for(let p=0;p<d.length;p+=16)s+=0.2126*d[p]+0.7152*d[p+1]+0.0722*d[p+2];luma.push(+(s/(d.length/16)/255).toFixed(4));
      g.font='bold 15px sans-serif';g.fillStyle='rgba(0,0,0,0.55)';g.fillRect(x+6,y+6,g.measureText(labels[i]).width+12,22);g.fillStyle='#ffd66b';g.fillText(labels[i],x+12,y+22);
    });
    return {png:c.toDataURL('image/png').split(',')[1],luma};
  })()`);
  if (!r || typeof r.png !== 'string') throw new Error('sheet composition failed: ' + JSON.stringify(r));
  return r;
}

const hideUi = (evalJs, opts) => (opts['keep-ui'] ? null : evalJs("(()=>{for(const el of document.body.children){if(el.tagName!=='CANVAS'&&el.tagName!=='SCRIPT')el.style.visibility='hidden'}})()"));

// ---------------------------------------------------------------------------------------------------------------------------------- timelapse
export async function runTimelapse({ opts, evalJs, send, sleep, out }) {
  await sleep(Number(opts.wait || 5000));
  const times = String(opts.times || '6,8,12,15,17.7,19,21,0').split(',').map(Number);
  const weather = Number(opts.weather ?? 0);
  const has = await evalJs('!!(window.__example && __example.clock)');
  if (has !== true) { out.error = 'timelapse needs a page with __example.clock (a DayNight), e.g. --page examples/world.html'; return; }
  await hideUi(evalJs, opts);
  const images = [], labels = [];
  for (const t of times) {
    await evalJs(`(()=>{const c=__example.clock;c.dayLength=0;c.weather=c.targetWeather=${weather};c.time=${t};c.apply();})()`);
    await sleep(Number(opts.settle || 900));
    images.push(await shotB64(send));
    labels.push(String(Math.floor(t)).padStart(2, '0') + ':' + String(Math.round((t % 1) * 60)).padStart(2, '0'));
  }
  const r = await compose(evalJs, images, labels, Number(opts.cols || 4), Number(opts.tile || 420));
  const file = resolve(opts.out || 'ai-out/timelapse.png');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(r.png, 'base64'));
  out.sheet = file; out.times = times; out.luma = r.luma;
  // sanity of the cycle: bright at noon, darkest in the small hours, dawn and dusk in between (only checks the times that were asked for)
  const at = (h) => { const i = times.findIndex((t) => Math.abs(t - h) < 0.01); return i < 0 ? null : r.luma[i]; };
  const noon = at(12), night = at(0), dawn = at(6) ?? at(8);
  const checks = [];
  if (noon !== null && night !== null) checks.push(['noon brighter than midnight', noon > night * 2]);
  if (noon !== null && dawn !== null) checks.push(['noon brighter than early morning', noon >= dawn]);
  if (weather === 0 && noon !== null) checks.push(['noon is not black', noon > 0.12]);
  out.checks = Object.fromEntries(checks);
  out.ok = checks.every(([, v]) => v);
}

// ---------------------------------------------------------------------------------------------------------------------------------- tour
// the default places of the world example: each is JS run in the page before the picture; `cam(x, z, up, dist, yaw, pitch)` aims the orbit camera
const CAM = `const cam=(x,z,up,dist,yaw,pitch)=>{const e=__example,T=e.terrain;e.setMode('orbit');const c=e.engine.camera;c.target=[x,T.heightAt(x,z)+up,z];c.distance=dist;c.yaw=yaw;c.pitch=pitch;};const clk=(t,w)=>{const c=__example.clock;c.dayLength=0;c.weather=c.targetWeather=w;c.time=t;c.apply();};`;
const DEFAULT_SPOTS = [
  { name: 'car', eval: `(()=>{${CAM}clk(12,0);const p=__example.car.chassis.position;cam(p[0],p[2],1.5,13,2.3,0.14);})()` },
  { name: 'vista', eval: `(()=>{${CAM}clk(10,0);const p=__example.car.chassis.position;cam(p[0]+120,p[2]+60,60,40,-1.2,0.12);})()` },
  { name: 'river', eval: `(()=>{${CAM}clk(14,0);const T=__example.terrain;const r=__example.rivers.find(r=>r.path.some(p=>p[0]>T.origin[0]+300&&p[0]<T.origin[0]+T.size-300&&p[1]>T.origin[1]+300&&p[1]<T.origin[1]+T.size-300));if(!r){return;}const i=Math.floor(r.path.length/2),p=r.path[i];cam(p[0],p[1],10,34,0.8,0.62);})()` },
  { name: 'forest floor', eval: `(()=>{${CAM}clk(11,0);cam(-210,70,3,6,0.9,0.05);})()` },
  { name: 'road ahead', eval: `(()=>{${CAM}clk(9,0);const r=__example.gen.startRoad;const p=r[24],q=r[34];cam(p[0],p[1],2.5,9,Math.atan2(q[0]-p[0],q[1]-p[1])+Math.PI,0.07);})()` },
  { name: 'sunset', eval: `(()=>{${CAM}clk(17.7,0);const p=__example.car.chassis.position;cam(p[0],p[2],1.5,14,2.9,0.1);})()` },
  { name: 'night', eval: `(()=>{${CAM}clk(23.5,0);const p=__example.car.chassis.position;cam(p[0],p[2],1.5,14,2.9,0.1);})()` },
  { name: 'storm', eval: `(()=>{${CAM}clk(13,1);const p=__example.car.chassis.position;cam(p[0],p[2],1.5,14,2.3,0.12);})()` },
];

export async function runTour({ opts, evalJs, send, sleep, out }) {
  const spots = opts.spots ? JSON.parse(readFileSync(resolve(opts.spots), 'utf8')) : DEFAULT_SPOTS;
  await hideUi(evalJs, opts);
  // freeze time so two runs of the same code give the same pictures (wind, water and clouds read the clock; physics stands still): `--live` keeps it running
  if (!opts.live) await evalJs("(()=>{performance.now=()=>100000;if(window.__example&&__example.engine)__example.engine.paused=true,__example.engine.time=50;})()");
  const images = [], labels = [];
  out.spots = [];
  for (const s of spots) {
    const r = await evalJs(s.eval);
    if (r && r.__error) { out.spots.push({ name: s.name, error: r.__error }); }
    await sleep(Number(opts.settle || 1800));
    images.push(await shotB64(send, false));
    labels.push(s.name);
  }
  const cols = Number(opts.cols || 3), tile = Number(opts.tile || 420);
  const sheet = await compose(evalJs, images, labels, cols, tile, 'png');
  const file = resolve(opts.out || 'ai-out/tour.png');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(sheet.png, 'base64'));
  out.sheet = file; out.luma = Object.fromEntries(labels.map((l, i) => [l, sheet.luma[i]]));
  if (opts.save) {
    const dir = resolve(opts.save);
    mkdirSync(dir, { recursive: true });
    images.forEach((b, i) => writeFileSync(join(dir, labels[i].replace(/[^a-z0-9]+/gi, '_') + '.png'), Buffer.from(b, 'base64')));
    out.saved = dir;
  }
  if (opts.baseline) {
    const dir = resolve(opts.baseline), thr = Number(opts.threshold || 0.5), pairs = [];
    for (let i = 0; i < labels.length; i++) {
      const f = join(dir, labels[i].replace(/[^a-z0-9]+/gi, '_') + '.png');
      if (existsSync(f)) pairs.push({ i, base: readFileSync(f).toString('base64') });
    }
    if (!pairs.length) { out.diff = 'no baseline pictures in ' + dir + ' (run with --save first)'; }
    else {
      const d = await evalJs(`(async()=>{
        const cur=${JSON.stringify(pairs.map((p) => images[p.i]))},base=${JSON.stringify(pairs.map((p) => p.base))},tw=${tile};
        const load=(b)=>new Promise((res,rej)=>{const im=new Image();im.onload=()=>res(im);im.onerror=()=>rej(new Error('image'));im.src='data:image/png;base64,'+b});
        const res=[];const th=Math.round(tw*720/1280);const dc=document.createElement('canvas');dc.width=tw*${Math.min(cols, pairs.length)};dc.height=th*Math.ceil(${pairs.length}/${cols});const dg=dc.getContext('2d');dg.fillStyle='#111';dg.fillRect(0,0,dc.width,dc.height);
        for(let k=0;k<cur.length;k++){
          const a=await load(cur[k]),b=await load(base[k]);
          const mk=(im)=>{const c=document.createElement('canvas');c.width=tw;c.height=th;const g=c.getContext('2d',{willReadFrequently:true});g.drawImage(im,0,0,tw,th);return g.getImageData(0,0,tw,th)};
          const A=mk(a),B=mk(b),out=dg.createImageData(tw,th);let changed=0,sum=0;
          for(let p=0;p<A.data.length;p+=4){const e=(Math.abs(A.data[p]-B.data[p])+Math.abs(A.data[p+1]-B.data[p+1])+Math.abs(A.data[p+2]-B.data[p+2]))/3;sum+=e;const hot=e>26;if(hot)changed++;
            out.data[p]=hot?255:A.data[p]*0.35;out.data[p+1]=hot?60:A.data[p+1]*0.35;out.data[p+2]=hot?60:A.data[p+2]*0.35;out.data[p+3]=255;}
          dg.putImageData(out,(k%${cols})*tw,Math.floor(k/${cols})*th);
          res.push({changedPct:+(100*changed/(A.data.length/4)).toFixed(2),meanDiff:+(sum/(A.data.length/4)/255*100).toFixed(2)});
        }
        return {res,png:dc.toDataURL('image/png').split(',')[1]};
      })()`);
      if (d && d.res) {
        out.diff = pairs.map((p, k) => ({ name: labels[p.i], ...d.res[k], flagged: d.res[k].changedPct > thr }));
        const df = file.replace(/\.png$/i, '') + '.diff.png';
        writeFileSync(df, Buffer.from(d.png, 'base64'));
        out.diffSheet = df;
        out.ok = !out.diff.some((x) => x.flagged);
      } else out.diff = 'diff failed: ' + JSON.stringify(d);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------- budget
export async function runBudget({ opts, evalJs, sleep, out }) {
  const limitsFile = resolve(opts.limits || join(root, 'tools', 'budgets.json'));
  const limits = existsSync(limitsFile) ? JSON.parse(readFileSync(limitsFile, 'utf8')) : {};
  const name = opts.name || String(opts.page || 'app.html').replace(/^examples\//, '').replace(/\.html$/, '');
  const lim = limits[name] || {};
  await sleep(Number(opts.wait || 6000));
  // CPU side: frames per second over 3 s of requestAnimationFrame
  const fps = await evalJs(`new Promise((res)=>{let n=0;const t0=performance.now();const f=()=>{n++;if(performance.now()-t0>3000)res(n/((performance.now()-t0)/1000));else requestAnimationFrame(f)};requestAnimationFrame(f)})`);
  out.fps = typeof fps === 'number' ? +fps.toFixed(1) : fps;
  // GPU side: per pass milliseconds with tools/pass-profile.js
  const prof = await evalJs(readFileSync(join(root, 'tools', 'pass-profile.js'), 'utf8'));
  let p = null;
  try { p = typeof prof === 'string' ? JSON.parse(prof) : null; } catch { /* not JSON */ }
  if (p && p.passes) {
    out.gpuMs = p.totalGpuMs;
    out.passes = p.passes.slice(0, 6);
    out.mainPassMs = p.passes.find((x) => x.label === 'r:solidParticles')?.msPerFrame ?? null;
  } else out.gpuMs = null;
  out.name = name; out.limits = lim;
  const fails = [];
  if (lim.minFps && typeof out.fps === 'number' && out.fps < lim.minFps) fails.push(`fps ${out.fps} < ${lim.minFps}`);
  if (lim.gpuMs && out.gpuMs !== null && out.gpuMs > lim.gpuMs) fails.push(`gpu ${out.gpuMs} ms > ${lim.gpuMs}`);
  if (lim.mainPassMs && out.mainPassMs !== null && out.mainPassMs > lim.mainPassMs) fails.push(`main pass ${out.mainPassMs} ms > ${lim.mainPassMs}`);
  out.fails = fails; out.ok = fails.length === 0;
  out.gpuTimed = out.gpuMs !== null;
}

