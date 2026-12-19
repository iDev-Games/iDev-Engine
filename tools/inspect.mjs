/**
 * `node tools/idev.mjs inspect ...` - the model inspector CLI (see docs/AI_GUIDE.md "Model inspector").
 *
 *   node tools/idev.mjs inspect --unit legionary [--clip idle] [--phase 0.1]
 *        [--views front,back,left,right,q1,q2,q3,top,head,torso,legs,hands]   (default: those 12 = "sheet")
 *        [--hide helmet,shield] [--only torso,armL_u]   (part names or joint names)
 *        [--ref reference.png [--refcrop x0,y0,x1,y1] [--refview q1]]   silhouette + width-profile comparison (crop = fractions of the image, to pick one figure of a turnaround)
 *        [--cols 4] [--tile 420] [--out sheet.png] [--size 640x640]
 *
 * Outputs: the contact sheet (--out), `<out>.proportions.json` and, with --ref, `<out>.ref.png`. Prints one JSON object.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve, extname } from 'node:path';

const DEFAULT_VIEWS = 'front,back,left,right,q1,q2,q3,top,head,torso,legs,hands';

export function inspectQuery(opts) {
  const q = new URLSearchParams({ demo: 'inspect', unit: String(opts.unit || 'legionary') });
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
  await sleep(1500);
  const tiles = [];
  for (const v of views) {
    const label = await evalJs(`__engine.inspect().view(${JSON.stringify(v)})`);
    if (label && label.__error) { out.error = label.__error; return; }
    await sleep(450);
    tiles.push({ label: String(label), data: await shoot() });
  }
  const prop = await evalJs('__engine.inspect().proportions()');
  const propFile = outFile.replace(/\.png$/, '') + '.proportions.json';
  writeFileSync(propFile, JSON.stringify(prop, null, 2));
  out.proportions = { file: propFile, bodyHeightCells: prop.bodyHeightCells, values: Object.fromEntries(prop.checks.map((c) => [c.name, c.value + ' ' + c.unit + (c.ref ? '  (typical ' + c.ref[0] + '-' + c.ref[1] + ')' + (c.ok ? '' : '  <-- CHECK') : '')])) };

  // ---- contact sheet, composed inside the page with a 2D canvas ----
  await evalJs('window.__imgs = []');
  for (const t of tiles) await evalJs(`window.__imgs.push(${JSON.stringify('data:image/png;base64,' + t.data)})`);
  const cols = Number(opts.cols || 4), tile = Number(opts.tile || 420);
  const title = `${opts.unit || 'legionary'}  clip=${opts.clip || 'idle'}${opts.hide ? '  hide=' + opts.hide : ''}${opts.only ? '  only=' + opts.only : ''}`;
  const sheet = await evalJs(`(async()=>{
    const labels=${JSON.stringify(tiles.map((t) => t.label))}, cols=${cols}, T=${tile}, rows=Math.ceil(labels.length/cols), top=34;
    const im0=await new Promise(r=>{const x=new Image(); x.onload=()=>r(x); x.src=window.__imgs[0];}); const TH=Math.round(T*im0.height/im0.width);
    const c=document.createElement('canvas'); c.width=cols*T; c.height=rows*TH+top; const g=c.getContext('2d');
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
    return c.toDataURL('image/png').split(',')[1];
  })()`);
  if (typeof sheet !== 'string') { out.error = 'sheet composition failed: ' + JSON.stringify(sheet); return; }
  writeFileSync(outFile, Buffer.from(sheet, 'base64'));
  out.sheet = outFile;
  out.flags = prop.flags;

  // ---- optional: compare the front silhouette with a reference image ----
  if (opts.ref) {
    const refPath = resolve(String(opts.ref));
    const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[extname(refPath).toLowerCase()] || 'image/png';
    const refUrl = `data:${mime};base64,` + readFileSync(refPath).toString('base64');
    await evalJs(`__engine.inspect().studio(2); __engine.inspect().view(${JSON.stringify(opts.refview || 'front')})`);
    await sleep(600);
    const keyShot = await shoot();
    await evalJs('__engine.inspect().studio(1)');
    await evalJs(`window.__refcrop=${JSON.stringify(opts.refcrop ? String(opts.refcrop).split(',').map(Number) : null)}; window.__ref=${JSON.stringify(refUrl)}; window.__key=${JSON.stringify('data:image/png;base64,' + keyShot)}`);
    const cmp = await evalJs(`(async()=>{
      const load=(u)=>new Promise(r=>{const x=new Image(); x.onload=()=>r(x); x.src=u;});
      let [ref,key]=await Promise.all([load(window.__ref),load(window.__key)]);
      if(window.__refcrop){ const [a0,b0,a1,b1]=window.__refcrop; const cw=Math.round((a1-a0)*ref.width), ch=Math.round((b1-b0)*ref.height); const cc=document.createElement('canvas'); cc.width=cw; cc.height=ch; cc.getContext('2d').drawImage(ref,a0*ref.width,b0*ref.height,cw,ch,0,0,cw,ch); ref=await load(cc.toDataURL('image/png')); }
      const H=512;
      // mask by distance from the corner background colour, crop to bbox, scale to a common height
      const prep=(im,thr)=>{
        const c=document.createElement('canvas'); c.width=im.width; c.height=im.height; const g=c.getContext('2d',{willReadFrequently:true}); g.drawImage(im,0,0);
        const d=g.getImageData(0,0,c.width,c.height).data, W=c.width, Hh=c.height;
        const px=(x,y)=>{const i=(y*W+x)*4; return [d[i],d[i+1],d[i+2]];};
        const cs=[px(1,1),px(W-2,1),px(1,Hh-2),px(W-2,Hh-2)]; const bg=[0,1,2].map(k=>cs.reduce((s,p)=>s+p[k],0)/4);
        const mask=new Uint8Array(W*Hh); let x0=W,x1=0,y0=Hh,y1=0;
        for(let y=0;y<Hh;y++)for(let x=0;x<W;x++){const i=(y*W+x)*4; const df=Math.abs(d[i]-bg[0])+Math.abs(d[i+1]-bg[1])+Math.abs(d[i+2]-bg[2]); const a=d[i+3]; if(df>thr&&a>40){mask[y*W+x]=1; if(x<x0)x0=x; if(x>x1)x1=x; if(y<y0)y0=y; if(y>y1)y1=y;}}
        return {mask,W,Hh,x0,x1,y0,y1};
      };
      const A=prep(ref,60), B=prep(key,30);
      const norm=(m)=>{ const h=m.y1-m.y0+1, s=H/h, w=Math.round((m.x1-m.x0+1)*s); const out=new Uint8Array(H*H*1); const OW=H; const ox=Math.round((OW-w)/2);
        for(let y=0;y<H;y++)for(let x=0;x<OW;x++){ const sx=Math.floor((x-ox)/s)+m.x0, sy=Math.floor(y/s)+m.y0; if(sx>=m.x0&&sx<=m.x1&&sy>=m.y0&&sy<=m.y1&&m.mask[sy*m.W+sx]) out[y*OW+x]=1; }
        return out; };
      const a=norm(A), b=norm(B);
      let inter=0, uni=0; for(let i=0;i<a.length;i++){ if(a[i]&&b[i])inter++; if(a[i]||b[i])uni++; }
      // width profile in 16 height bands
      const bands=[]; for(let k=0;k<16;k++){ const y0=Math.floor(k*H/16), y1=Math.floor((k+1)*H/16); let wa=0,wb=0,n=0; for(let y=y0;y<y1;y++){ let ra=0,rb=0; for(let x=0;x<H;x++){ra+=a[y*H+x]; rb+=b[y*H+x];} wa+=ra; wb+=rb; n++; } bands.push({from:+(k/16).toFixed(2), to:+((k+1)/16).toFixed(2), refWidth:+(wa/n/H).toFixed(3), modelWidth:+(wb/n/H).toFixed(3), ratio: wa>0? +(wb/wa).toFixed(2): null}); }
      // picture: reference | model silhouette | overlay (white both, red model only, cyan reference only)
      const c=document.createElement('canvas'); c.width=H*3+20; c.height=H+30; const g=c.getContext('2d'); g.fillStyle='#14161a'; g.fillRect(0,0,c.width,c.height);
      const draw=(f,ox)=>{ const im=g.createImageData(H,H); for(let i=0;i<H*H;i++){ const [r,gg,bb]=f(i); im.data[i*4]=r; im.data[i*4+1]=gg; im.data[i*4+2]=bb; im.data[i*4+3]=255; } g.putImageData(im,ox,30); };
      draw(i=>a[i]?[210,210,210]:[30,32,38],0); draw(i=>b[i]?[255,214,107]:[30,32,38],H+10);
      draw(i=>a[i]&&b[i]?[240,240,240]:b[i]?[230,60,60]:a[i]?[60,200,230]:[30,32,38],2*H+20);
      g.font='bold 16px system-ui'; g.fillStyle='#fff'; g.fillText('reference',8,20); g.fillText('model',H+18,20); g.fillText('overlay: red = model only, cyan = reference only',2*H+28,20);
      return { iou:+(inter/uni).toFixed(3), bands, picture:c.toDataURL('image/png').split(',')[1] };
    })()`);
    if (cmp && cmp.picture) {
      const refOut = outFile.replace(/\.png$/, '') + '.ref.png';
      writeFileSync(refOut, Buffer.from(cmp.picture, 'base64'));
      out.reference = { silhouetteIoU: cmp.iou, image: refOut, widthBands: cmp.bands, note: 'bands run top (0) to bottom (1) of the body; ratio = model width / reference width (1.0 = match)' };
    } else out.reference = { error: JSON.stringify(cmp) };
  }
}
