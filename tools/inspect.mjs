/**
 * `node tools/idev.mjs inspect ...` - the model inspector CLI (see docs/AI_GUIDE.md "Model inspector").
 *
 *   node tools/idev.mjs inspect --unit legionary [--clip idle] [--phase 0.1]
 *        [--views front,back,left,right,q1,q2,q3,top,head,torso,legs,hands]   (default: those 12 = "sheet")
 *        [--hide helmet,shield] [--only torso,armL_u]   (part names or joint names)
 *        [--ref reference.png [--refcrop x0,y0,x1,y1] [--refview q1]]   silhouette + width-profile comparison (crop = fractions of the image, to pick one figure of a turnaround)
 *        [--refs "view@x0,y0,x1,y1;view@..."]   several views of one reference sheet at once, plus a photo | render | blend picture per view (tools/refcompare.mjs)
 *        [--strip 8 [--clip walk]]   FILM STRIP: instead of several views, one view per row (the first --views entry, default right) at N evenly spaced phases of the clip
 *        [--parts]   LABELLED PART SHEET: every part gets its own flat colour and the sheet gets a legend (swatch + part name, joint); the legend is also in the JSON (`out.legend`)
 *        [--cols 4] [--tile 420] [--out sheet.png] [--size 640x640]
 *
 * Outputs: the contact sheet (--out), `<out>.proportions.json` and, with --ref, `<out>.ref.png`. Prints one JSON object.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { runRefs } from './refcompare.mjs';

const DEFAULT_VIEWS = 'front,back,left,right,q1,q2,q3,top,head,torso,legs,hands';

export function inspectQuery(opts) {
  const q = new URLSearchParams({ demo: 'inspect', unit: String(opts.unit || 'legionary') });
  if (opts.model) { q.set('model', '/__user/' + relative(process.cwd(), resolve(String(opts.model))).split(String.fromCharCode(92)).join('/')); q.set('unit', 'user-model'); }   // YOUR model (needs --static: the page then loads it from your folder)
  if (opts.clip) q.set('clip', String(opts.clip));
  if (opts.phase !== undefined) q.set('phase', String(opts.phase));
  if (opts.hide) q.set('hide', String(opts.hide));
  if (opts.only) q.set('only', String(opts.only));
  return '?' + q.toString();
}

export async function runInspect({ opts, evalJs, send, sleep, out }) {
  const views = String(opts.views || DEFAULT_VIEWS).split(',').filter(Boolean);
  const outFile = resolve(opts.out || 'inspect.png');
  mkdirSync(dirname(outFile), { recursive: true });
  const shoot = async () => (await send('Page.captureScreenshot', { format: 'png' })).data;
  if (!opts.fast) await sleep(1500);       // `fast` (live session): the caller already waited for rendered frames
  if (opts.views === 'ortho') {            // front, side and top to one scale with dimensions, drawn by the CPU rasteriser
    const o = await evalJs('__engine.inspect().orthoSheet()');
    if (!o || o.__error) { out.error = o?.__error ?? 'orthoSheet failed'; return; }
    writeFileSync(outFile, Buffer.from(o.png.split(',')[1], 'base64'));
    delete o.png;
    out.sheet = outFile;
    out.dimensions = o;
    return;
  }
  const tiles = [];
  let legend = [];
  await evalJs('__engine.inspect().setInfo(false)');                 // the info panel is for people at the viewer, not for the contact sheet
  if (opts.wire) await evalJs('__engine.inspect().crowd.wireframe = true');
  if (opts.parts) { legend = await evalJs('__engine.inspect().tint(true)'); if (legend && legend.__error) { out.error = legend.__error; return; } out.legend = legend; await sleep(800); }
  const strip = Number(opts.strip || 0), clip = String(opts.clip || 'idle');
  // a film strip: the same view at N phases of the clip (a frozen pose each); otherwise one tile per view at the requested phase
  const jobs = strip > 0 ? (opts.views ? views : ['right']).flatMap((v) => Array.from({ length: strip }, (_, k) => ({ v, phase: k / strip }))) : views.map((v) => ({ v, phase: undefined }));
  for (const j of jobs) {
    if (j.phase !== undefined) await evalJs(`__engine.inspect().pose(${JSON.stringify(clip)}, ${j.phase})`);
    const label = await evalJs(`__engine.inspect().view(${JSON.stringify(j.v)})`);
    if (label && label.__error) { out.error = label.__error; return; }
    await sleep(j.phase !== undefined ? 700 : 450);
    tiles.push({ label: j.phase !== undefined ? `${label} ${clip} ${j.phase.toFixed(2)}` : String(label), data: await shoot() });
  }
  if (strip > 0) opts.cols = strip;
  const prop = await evalJs('__engine.inspect().proportions()');
  const propFile = outFile.replace(/\.png$/, '') + '.proportions.json';
  writeFileSync(propFile, JSON.stringify(prop, null, 2));
  out.lint = prop.lint;
  out.smoothness = prop.smoothness;   // S-shaped wobbles in body lines (lintSmoothness): informational, worst first
  out.surfaces = prop.surfaces;       // z-fighting parts, inside-out shading, degenerate triangles (lintSurfaces)
  out.proportions = { file: propFile, bodyHeightCells: prop.bodyHeightCells, values: Object.fromEntries(prop.checks.map((c) => [c.name, c.value + ' ' + c.unit + (c.ref ? '  (typical ' + c.ref[0] + '-' + c.ref[1] + ')' + (c.ok ? '' : '  <-- CHECK') : '')])) };

  // ---- contact sheet, composed inside the page with a 2D canvas ----
  await evalJs('window.__imgs = []');
  for (const t of tiles) await evalJs(`window.__imgs.push(${JSON.stringify('data:image/png;base64,' + t.data)})`);
  const cols = Number(opts.cols || 4), tile = Number(opts.tile || 420);
  const title = `${opts.model ? String(opts.model) : (opts.unit || 'legionary')}  clip=${opts.clip || 'idle'}${opts.hide ? '  hide=' + opts.hide : ''}${opts.only ? '  only=' + opts.only : ''}`;
  const sheet = await evalJs(`(async()=>{
    const labels=${JSON.stringify(tiles.map((t) => t.label))}, cols=${cols}, T=${tile}, rows=Math.ceil(labels.length/cols), top=34;
    const im0=await new Promise(r=>{const x=new Image(); x.onload=()=>r(x); x.src=window.__imgs[0];}); const TH=Math.round(T*im0.height/im0.width);
    const c=document.createElement('canvas'); const LG=${JSON.stringify(legend)}, rowH=18, perCol=Math.max(1,Math.floor((rows*TH-6)/rowH)), lcols=LG.length?Math.ceil(LG.length/perCol):0, LW=lcols*(210); c.width=cols*T+LW; c.height=Math.max(rows*TH, LG.length?Math.min(LG.length,perCol)*rowH+8:0)+top; const g=c.getContext('2d');
    g.fillStyle='#14161a'; g.fillRect(0,0,c.width,c.height);
    g.font='bold 18px system-ui'; g.fillStyle='#fff'; g.fillText(${JSON.stringify(title)}, 10, 23);
    for(let i=0;i<labels.length;i++){
      const im=await new Promise(r=>{const x=new Image(); x.onload=()=>r(x); x.src=window.__imgs[i];});
      const x=(i%cols)*T, y=top+Math.floor(i/cols)*TH;
      g.drawImage(im, x, y, T, TH);
      g.strokeStyle='#000'; g.strokeRect(x+.5,y+.5,T-1,TH-1);
      g.font='bold 15px system-ui'; g.fillStyle='rgba(0,0,0,.6)'; g.fillRect(x+4,y+4,g.measureText(labels[i]).width+12,22);
      g.fillStyle='#ffd66b'; g.fillText(labels[i], x+10, y+20);
    }
    g.font='13px system-ui';
    LG.forEach((p,i)=>{const lx=cols*T+Math.floor(i/perCol)*210+10, ly=top+6+(i%perCol)*rowH; g.fillStyle=p.color; g.fillRect(lx,ly+2,14,12); g.strokeStyle='#000'; g.strokeRect(lx+.5,ly+2.5,13,11); g.fillStyle='#e8e8e8'; g.fillText(p.name+(p.mirrored?' (L+R)':'')+'  '+p.joint, lx+20, ly+13);});
    return c.toDataURL('image/png').split(',')[1];
  })()`);
  if (typeof sheet !== 'string') { out.error = 'sheet composition failed: ' + JSON.stringify(sheet); return; }
  writeFileSync(outFile, Buffer.from(sheet, 'base64'));
  out.sheet = outFile;
  out.flags = prop.flags;

  // ---- optional: compare with a reference image, one or several views (see tools/refcompare.mjs) ----
  if (opts.ref) await runRefs({ opts, evalJs, sleep, shoot, outFile, out });
}
