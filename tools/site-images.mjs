#!/usr/bin/env node
/**
 * Regenerates the pictures of the website and the README (public/img/*) from the live demos: one headless shot each (clean view, the demo shell hidden), cropped to the size the page wants.
 *
 *   node tools/site-images.mjs [name ...]     all of them, or only the named ones (world, ruin, house, interior, props, flight, materials, scene, ragdoll, legion, castle, tower, physics, dam, water, inspector, social)
 *
 * Needs Python with Pillow (`pip install pillow`) for the crop and the JPEG. The shots go to ai-out/site/ first (full size PNG), then the finished files to public/img/.
 * To change a picture, change its entry below (a camera, a time of day, a wait) and run this for just that name.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = join(root, 'ai-out', 'site');
mkdirSync(tmp, { recursive: true });

/** The world at golden hour: the camera on the first village, houses, villagers and the car in view. */
const WORLD = (time, weather, dist, pitch, yawAdd) => `(async()=>{const e=__example,cm=e.engine.camera;e.setMode('orbit');const cl=e.clock;cl.dayLength=0;cl.time=${time};cl.targetWeather=${weather};cl.weather=${weather};cl.apply();
  e.syncBuildings(0,-30);e.syncLife(0,-30);await new Promise(r=>setTimeout(r,1800));e.syncBuildings(0,-30);e.syncLife(0,-30);
  const l=[...e.liveB.values()].sort((a,b)=>Math.hypot(a.site.x,a.site.z+30)-Math.hypot(b.site.x,b.site.z+30))[0];
  if(l){cm.target=[l.site.x,e.terrain.heightAt(l.site.x,l.site.z)+3,l.site.z];cm.yaw=l.site.yaw+${yawAdd};}
  cm.distance=${dist};cm.pitch=${pitch};await new Promise(r=>setTimeout(r,7000));return !!l})()`;

const SPECS = [
  { name: 'world', file: 'world.jpg', w: 1256, h: 581, page: 'examples/world.html', wait: 2500, eval: WORLD(17.3, 0.12, 52, 0.3, 0.8) },
  { name: 'materials', file: 'materials.jpg', w: 1200, h: 630, page: 'examples/materials.html', wait: 4500 },
  { name: 'scene', file: 'scene.jpg', w: 1256, h: 581, page: 'examples/scene.html', wait: 5000 },
  { name: 'ragdoll', file: 'ragdoll.jpg', w: 1256, h: 581, page: 'examples/ragdoll.html', wait: 5000, eval: '(()=>{const c=__example.engine.camera;c.distance=Math.min(c.distance,16);c.pitch=0.25;return 1})()' },
  { name: 'legion', file: 'legion.jpg', w: 1256, h: 581, page: 'examples/crowd.html', wait: 6000, eval: '(()=>{const c=__example.engine.camera;c.distance=34;c.pitch=0.16;return 1})()' },
  { name: 'castle', file: 'castle.jpg', w: 1256, h: 581, page: 'app.html', query: '?demo=battle&n=300&def=40', wait: 8000, eval: '(async()=>{for(let i=0;i<14;i++){__engine.bombard();await new Promise(r=>setTimeout(r,500))}await new Promise(r=>setTimeout(r,7000));return 1})()' },
  { name: 'tower', file: 'tower.jpg', w: 1256, h: 581, page: 'examples/tower.html', wait: 4000, eval: '(async()=>{const e=__example;const cx=e.fps.x,cz=e.fps.z+40;for(const [dy,dx] of [[5,-3],[5,3],[14,0]]){e.world.explode(cx+dx,dy,cz-6,8,140);await new Promise(r=>setTimeout(r,400))}e.fps.pitch=0.12;await new Promise(r=>setTimeout(r,6500));return 1})()' },
  { name: 'physics', file: 'physics.png', w: 1256, h: 581, page: 'examples/physics.html', wait: 5000, eval: '(()=>{const c=__example.engine.camera;c.distance=52;c.pitch=0.22;return 1})()' },
  { name: 'dam', file: 'dam.png', w: 1256, h: 581, page: 'examples/dam.html', wait: 3000, eval: '(async()=>{const w=__example.world;w.explode(64,9,64,9,130);await new Promise(r=>setTimeout(r,7500));return 1})()' },
  { name: 'ruin', file: 'ruin.jpg', w: 1256, h: 581, page: 'examples/houses.html', query: '?view=ruin&seed=4&yaw=0.8&dist=62&ty=14', wait: 4000 },
  { name: 'house', file: 'house.jpg', w: 1256, h: 581, page: 'examples/houses.html', query: '?seed=3&view=out&yaw=0.55&time=16&dist=42', wait: 4000 },
  { name: 'interior', file: 'interior.jpg', w: 1256, h: 581, page: 'examples/houses.html', query: '?seed=3&view=in&yaw=1.4&tx=-12&tz=4.4&ty=2&dist=9&pitch=0.12', wait: 4000 },
  { name: 'props', file: 'props.jpg', w: 1256, h: 581, page: 'examples/houses.html', query: '?view=props&dist=16&yaw=0.2', wait: 4000 },
  { name: 'flight', file: 'flight.jpg', w: 1256, h: 581, page: 'examples/world.html', query: '?cam=free&hills=1', wait: 14000, eval: `(()=>{const e=__example;for(let i=0;i<30;i++)e.gen.prepare(-318,-355,3,1);e.syncRuins(-318,-355);const l=[...e.liveR.values()][0],ln=l.r.worldLine(),a=ln[0],b=ln[1],dx=b[0]-a[0],dz=b[2]-a[2],L=Math.hypot(dx,dz),ux=dx/L,uz=dz/L,c=e.engine.camera;c.target=[a[0]+ux*30,a[1],a[2]+uz*30];c.distance=30;c.pitch=0;c.yaw=Math.atan2(-ux,-uz);return 1})()` },
  { name: 'water', file: 'water.jpg', w: 1256, h: 581, page: 'app.html', query: '?mat=water&n=262144', wait: 9000 },
];

/** Run in the page before the shot: hides the demo caption and back link (body.clean), the engine's HUD layer and the sandbox HUD. */
const HIDE = "document.body.classList.add('clean');document.querySelectorAll('.idev-ui').forEach((e)=>{e.style.display='none'});const h=document.getElementById('hud');if(h)h.style.display='none';const tl=document.getElementById('tools');if(tl)tl.style.display='none';[...document.body.children].forEach((el)=>{if(el.tagName==='DIV'&&!el.id&&getComputedStyle(el).position==='fixed')el.style.display='none'})";
const only = process.argv.slice(2);
const run = (args) => spawnSync(process.execPath, [join(root, 'tools', 'idev.mjs'), ...args], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
const crop = (src, dst, w, h, jpg) => spawnSync('python', ['-c', `
from PIL import Image
im = Image.open(r'''${src}''').convert('RGB'); W, H = ${w}, ${h}
s = max(W / im.width, H / im.height); im = im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)
l, t = (im.width - W) // 2, (im.height - H) // 2; im = im.crop((l, t, l + W, t + H))
im.save(r'''${dst}''', **({'quality': 88, 'optimize': True} if ${jpg ? 'True' : 'False'} else {'optimize': True}))
`], { encoding: 'utf8' });

for (const s of SPECS) {
  if (only.length && !only.includes(s.name)) continue;
  const png = join(tmp, s.name + '.png');
  const args = ['shot', '--page', s.page, '--pre', HIDE, '--wait', String(s.wait), '--size', s.size ?? '1280x720', '--out', png];
  if (s.query) args.push('--query', s.query);
  if (s.eval) args.push('--eval', s.eval);
  const r = run(args);
  let err = '';
  try { const j = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'))); err = j.pageError || (j.errors && j.errors.length ? JSON.stringify(j.errors[0]) : ''); } catch { err = 'no JSON from the shot'; }
  if (!existsSync(png)) { console.log(s.name.padEnd(10), 'FAILED', err); continue; }
  const c = crop(png, join(root, 'public', 'img', s.file), s.w, s.h, s.file.endsWith('.jpg'));
  console.log(s.name.padEnd(10), c.status === 0 ? 'ok  -> public/img/' + s.file : 'crop failed ' + c.stderr, err ? '(page: ' + err + ')' : '');
}
