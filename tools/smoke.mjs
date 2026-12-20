#!/usr/bin/env node
/**
 * Smoke test: opens every demo and example in the headless GPU browser (tools/idev.mjs) and fails if a page does not become
 * ready or reports ANY page / console / GPU error. Also checks that the built npm library (dist-lib) imports in plain Node.
 *
 *   npm run smoke                 all pages (about 3-4 minutes)
 *   npm run smoke -- --only ragdoll,crowd     only pages whose name contains one of these
 *   npm run smoke -- --lib                    only the package import checks (no browser, no GPU): what `npm publish` runs
 *
 * Needs a GPU-capable Chromium/Edge (see tools/idev.mjs). Exit code 1 on any failure, so it can gate a CI job on a GPU runner.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const libOnly = process.argv.includes('--lib');
const only = (() => { const i = process.argv.indexOf('--only'); return i > 0 ? process.argv[i + 1].split(',') : null; })();

const PAGES = [
  { name: 'battle (castle + armies)', page: 'app.html', query: '?demo=battle&n=300&def=40' },
  { name: 'models (unit x clip line-up)', page: 'app.html', query: '?demo=models' },
  { name: 'army march', page: 'app.html', query: '?demo=army&n=500' },
  { name: 'forest', page: 'app.html', query: '?demo=forest&trees=3000&half=250',
    // D must strafe to the camera's right-hand side (this was inverted in 0.1.0): fps.right has to agree with the camera's own right vector
    assert: "(async()=>{const f=__engine.forest().fps;const fr=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));for(const yaw of [0,1.3,-2.2]){f.yaw=yaw;await fr();const r=__engine.camera.matrices(1.7).right;const d=r[0]*f.right[0]+r[2]*f.right[1];if(d<0.97)return false;}return true})()" },
  { name: 'ragdoll', page: 'app.html', query: '?demo=ragdoll' },
  { name: 'inspect (model inspector)', page: 'app.html', query: '?demo=inspect&unit=legionary' },
  { name: 'water sandbox', page: 'app.html', query: '?mat=water&n=65536' },
  { name: 'truck crash', page: 'app.html', query: '?mat=solid&scene=crash&drive=1&auto=1' },
  { name: 'example: crowd (+ GPU ragdolls)', page: 'examples/crowd.html', query: '',
    // a blast must turn the soldiers in its radius into ragdolls (GPU solver, spawn + step kernels), and they must come to rest
    assert: "(async()=>{const e=__example;await new Promise(s=>setTimeout(s,1500));e.legion.blast([64,0,-20],40);await new Promise(s=>setTimeout(s,2500));const st=await e.legion.ragdollStats();return st.allocated>50})()" },
  { name: 'example: ragdoll', page: 'examples/ragdoll.html', query: '' },
  { name: 'example: scene (meshes, materials, lights, glTF)', page: 'examples/scene.html', query: '',
    // 14 meshes (hierarchy included); the generated GLB loads as 1 textured mesh with no warnings; instanced normal matrix = inverse transpose; the mesh behind the camera is frustum culled; a child's world position follows its rotated group; ray casts find the right mesh and instance; picking through the camera works
    assert: "(async()=>{const e=__example;await new Promise(s=>setTimeout(s,2000));const i=10,sy=1+0.6*Math.sin(i*0.17);const nm=e.field.matrices[i*32+16+5];const mp=e.engine.renderer.meshPass;const I=await import('/src/index.ts');const g=new I.Group();g.position=[10,0,0];g.setEuler(0,Math.PI/2,0);const c=new I.Mesh(I.boxGeometry(2,2,2),new I.Material());c.position=[0,0,5];g.add(c);g.updateWorldMatrix();const wp=c.getWorldPosition();const r1=I.Raycaster.first([c],[15,10,0],[0,-1,0]);const im=new I.InstancedMesh(I.boxGeometry(1,1,1),new I.Material(),5);for(let k=0;k<5;k++)im.setTRSAt(k,[k*4,0,0],[0,0,0,1],[1,1,1]);const r2=I.Raycaster.first([im],[12,5,0],[0,-1,0]);return e.engine.scene.meshes.length===14&&e.loaded.meshes.length===1&&e.loaded.textures.length===1&&e.loaded.warnings.length===0&&Math.abs(nm-1/sy)<1e-3&&mp.culled>=1&&Math.abs(wp[0]-15)<1e-3&&Math.abs(wp[2])<1e-3&&r1&&Math.abs(r1.distance-9)<1e-3&&r2&&r2.instanceId===3&&Math.abs(r2.distance-4.5)<1e-3})()" },
  { name: 'skinned glTF: joint matrices place a vertex where the animation says', page: 'examples/scene.html', query: '',
    assert: "(async()=>{const e=__example; const I=await import('/src/index.ts');await new Promise(s=>setTimeout(s,1500));const glb=await e.buildSkinnedGlb();const g=await I.loadGLTF(e.engine.device,glb,{scale:1});const mx=new I.AnimationMixer(); mx.play(g.animations[0]); mx.update(1.0); g.root.updateWorldMatrix();const mesh=g.meshes[0], sk=mesh.skeleton, M=sk.computeMatrices(), geo=mesh.geometry;const v=12;const x=geo.positions[v*3], y=geo.positions[v*3+1], z=geo.positions[v*3+2];const m=M.subarray(32,48);const got=[m[0]*x+m[4]*y+m[8]*z+m[12], m[1]*x+m[5]*y+m[9]*z+m[13], m[2]*x+m[6]*y+m[10]*z+m[14]];const a1=0.7,a2=0.9;let px=x*Math.cos(a2), py=x*Math.sin(a2)+1.5;let qx=px*Math.cos(a1)-py*Math.sin(a1), qy=px*Math.sin(a1)+py*Math.cos(a1)+1.5;const exp=[qx,qy,z];const err=Math.max(Math.abs(got[0]-exp[0]),Math.abs(got[1]-exp[1]),Math.abs(got[2]-exp[2]));return e.sway.meshes.length===1 && e.sway.meshes[0].skeleton && e.sway.meshes[0].skeleton.joints.length===3 && g.animations.length===1 && g.animations[0].tracks.length===2 && Math.abs(g.animations[0].duration-2)<1e-6 && geo.isSkinned && err<1e-3 && g.warnings.length===0;})()" },
  { name: 'example: tower (addBody + explode + chunks)', page: 'examples/tower.html', query: '',
    // the click handler must break a good part of the tower (and rigid chunk promotion must be callable)
    assert: "(async()=>{const e=__example;const w=e.engine.world;await new Promise(s=>setTimeout(s,1200));e.fps.pitch=0.5;await e.fps.clicks[0]();await new Promise(s=>setTimeout(s,2500));const st=await w.solidStats();await w.promoteChunks();return st.particles>3000&&st.brokenPct>5})()" },
  { name: 'bricks: PlayerCollider climbs a 1-cell step, stops at a 3-cell block', page: 'examples/tower.html', query: '',
    assert: "(async()=>{const e=__example;const w=e.engine.world;await new Promise(s=>setTimeout(s,1200));const box=(x0,z0,sx,sz,h)=>{const xs=[],ys=[],zs=[];for(let y=0;y<h;y++)for(let i=0;i<sx;i++)for(let k=0;k<sz;k++){xs.push(x0+i);ys.push(y);zs.push(z0+k)}return {x:Int32Array.from(xs),y:Int32Array.from(ys),z:Int32Array.from(zs),count:xs.length}};w.addBody(box(20,30,6,6,1),{asleep:true});w.addBody(box(40,30,6,6,3),{asleep:true});await new Promise(s=>setTimeout(s,600));await e.pc.refresh(33,33);const walk=(x0,z0,dx,dz,n)=>{let x=x0,z=z0,maxG=0,blocked=false;e.pc.collide(x,z);for(let i=0;i<n;i++){const r=e.pc.collide(x+dx,z+dz);if(Math.abs(r[0]-(x+dx))>1e-6||Math.abs(r[1]-(z+dz))>1e-6){blocked=true}x=r[0];z=r[1];maxG=Math.max(maxG,e.pc.ground(x,z))}return {x:+x.toFixed(2),z:+z.toFixed(2),maxGround:+maxG.toFixed(2),blocked}};const toStep=walk(17,33,0.4,0,30);const toBlock=walk(36,33,0.4,0,30);return toStep.maxGround>=0.9&&!toStep.blocked&&toStep.x>26&&toBlock.blocked&&toBlock.x<40})()" },
  { name: 'bricks: pushBrick frees one cell, PlayerCollider blocks walls', page: 'examples/tower.html', query: '',
    // 1) pushBrick must free (about) one cell: a tiny change in bonds, not a blast. 2) a player at the wall must be blocked and the map must see solids.
    assert: "(async()=>{const e=__example;const w=e.engine.world;await new Promise(s=>setTimeout(s,1500));const b0=(await w.solidStats()).bondsAlive;e.fps.pitch=0.0;const {origin,dir}=e.fps.ray();const hit=await w.pushBrick(origin,dir,14);await new Promise(s=>setTimeout(s,800));const b1=(await w.solidStats()).bondsAlive;const lost=b0-b1;await e.pc.refresh(64,50);let x=64,z=50,blocked=false;for(let i=0;i<40;i++){const r=e.pc.collide(x,z+0.4);if(r[1]<z+0.39){blocked=true;break}x=r[0];z=r[1];}return hit.kind==='particle'&&lost>0&&lost<60&&blocked&&e.pc.mapped>1000})()" },
].filter((p) => !only || only.some((o) => p.name.includes(o) || p.page.includes(o)));

const results = [];
let failed = 0;

// 1. the npm library must import without a browser (no top-level window/location use)
if (!only) {
  const lib = join(root, 'dist-lib', 'idev-engine.js');
  if (!existsSync(lib)) {
    results.push({ name: 'npm library import', ok: false, detail: 'dist-lib missing - run npm run build:lib first' });
    failed++;
  } else {
    for (const [label, file] of [['npm library import (idev-engine)', lib], ['npm advanced entry import (idev-engine/advanced)', join(root, 'dist-lib', 'advanced.js')]]) {
      const code = `import(${JSON.stringify('file:///' + file.replace(/\\/g, '/'))}).then(m=>{console.log(Object.keys(m).length)}).catch(e=>{console.error(e.message);process.exit(1)})`;
      const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });
      const ok = r.status === 0;
      results.push({ name: label, ok, detail: ok ? `${r.stdout.trim()} exports` : (r.stderr || '').trim() });
      if (!ok) failed++;
    }
  }
}

// 2. every page in the headless GPU browser
for (const p of (libOnly ? [] : PAGES)) {
  const args = [join(root, 'tools', 'idev.mjs'), 'shot', '--page', p.page, '--wait', '4000', '--out', join(root, 'ai-out', 'smoke.png')];
  if (p.query) args.push('--query', p.query);
  if (p.assert) args.push('--eval', p.assert);
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', cwd: root, maxBuffer: 1 << 26 });
  let out;
  try { out = JSON.parse(r.stdout); } catch { out = { fatal: (r.stdout + r.stderr).slice(0, 300) }; }
  const errs = [...(out.errors ?? []), ...(out.pageError ? [out.pageError] : []), ...(out.fatal ? [out.fatal] : [])];
  if (p.assert && out.evalResult !== true) {
    // undefined = the page never answered (it crashed, the GPU device was lost, or the browser could not start): say so instead of throwing
    const shown = out.evalResult === undefined ? 'no result (the page crashed or never finished; re-run with: npm run smoke -- --only ' + p.name.split(' ')[1] + ')' : String(JSON.stringify(out.evalResult)).slice(0, 100);
    errs.push('assertion failed: ' + shown);
  }
  const ok = out.ready === true && errs.length === 0;
  results.push({ name: p.name, ok, detail: ok ? 'ready, no errors' : (out.ready ? '' : 'not ready; ') + errs.join(' | ').slice(0, 300) });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${p.name}${ok ? '' : '\n      ' + results[results.length - 1].detail}`);
}
if (!only) for (const r of results.slice(0, 2)) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}  ${r.detail}`);
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
