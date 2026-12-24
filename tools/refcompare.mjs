/**
 * Reference comparison for the model inspector (used by `inspect --ref`). For each requested view it
 *   1. renders the model on a flat backdrop (a silhouette) and in studio light (a normal picture),
 *   2. crops the matching figure out of the reference image,
 *   3. writes a silhouette picture  (reference | model | overlay: red = model only, cyan = reference only),
 *   4. writes a photo picture       (reference | model render | 50% blend)  to compare features: windows, wheels, lamps, creases,
 *   5. reports the silhouette IoU and a width profile in 16 bands.
 *
 *   --ref photo.png --refview right --refcrop x0,y0,x1,y1          one view (crop = fractions of the image)
 *   --fov 20   (degrees; the camera of the model picture. Photographs are not orthographic: 0 = orthographic, try 10 to 25 for product shots)
 *   --ref sheet.png --refs "right@0.335,0.13,0.665,0.372;front@0.17,0.5,0.47,0.9;back@0.53,0.5,0.84,0.9"      several views of one sheet
 *
 * The figure is cut out by its distance from the corner colour of the crop, so crop above any ground shadow. Both silhouettes are fitted
 * to the larger side and bottom aligned, so wide subjects (cars) and tall ones (people) both work.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { edgeCompare } from './edgecompare.mjs';

export function parseRefs(opts) {
  if (opts.refs) {
    return String(opts.refs).split(';').map((s) => s.trim()).filter(Boolean).map((s) => {
      const [view, crop] = s.split('@');
      return { view: view.trim(), crop: crop ? crop.split(',').map(Number) : null };
    });
  }
  return [{ view: String(opts.refview || 'front'), crop: opts.refcrop ? String(opts.refcrop).split(',').map(Number) : null }];
}

export async function runRefs({ opts, evalJs, sleep, shoot, outFile, out }) {
  const refPath = resolve(String(opts.ref));
  const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[extname(refPath).toLowerCase()] || 'image/png';
  await evalJs(`window.__ref=${JSON.stringify(`data:${mime};base64,` + readFileSync(refPath).toString('base64'))}`);
  const base = outFile.replace(/\.png$/, '');
  out.references = [];
  const dump = { size: 256, views: [] };
  await evalJs(`window.__edgeCompare=${edgeCompare.toString()}`);
  await evalJs(`window.__dump=${opts['dump-masks'] ? 'true' : 'false'}`);
  for (const spec of parseRefs(opts)) {
    // the model is drawn by the CPU rasteriser: an exact silhouette with a transparent background (no backdrop, no GPU)
    const png = await evalJs(`__engine.inspect().rasterPng(${JSON.stringify(spec.view)}, 640, ${Number(opts.fov || 0) * Math.PI / 180})`);
    await evalJs(`window.__refcrop=${JSON.stringify(spec.crop)}; window.__key=${JSON.stringify(png)}; window.__lit=${JSON.stringify(png)}`);
    const cmp = await evalJs(`(async()=>{
      const load=(u)=>new Promise(r=>{const x=new Image(); x.onload=()=>r(x); x.src=u;});
      let [ref,key,lit]=await Promise.all([load(window.__ref),load(window.__key),load(window.__lit)]);
      const crop=window.__refcrop;
      if(crop){ const [a0,b0,a1,b1]=crop; const cw=Math.round((a1-a0)*ref.width), ch=Math.round((b1-b0)*ref.height); const cc=document.createElement('canvas'); cc.width=cw; cc.height=ch; cc.getContext('2d').drawImage(ref,Math.round(a0*ref.width),Math.round(b0*ref.height),cw,ch,0,0,cw,ch); ref=await load(cc.toDataURL('image/png')); }
      const H=512;
      const prep=(im,thr,alpha)=>{
        const c=document.createElement('canvas'); c.width=im.width; c.height=im.height; const g=c.getContext('2d',{willReadFrequently:true}); g.drawImage(im,0,0);
        const d=g.getImageData(0,0,c.width,c.height).data, W=c.width, Hh=c.height;
        const px=(x,y)=>{const i=(y*W+x)*4; return [d[i],d[i+1],d[i+2]];};
        const cs=[px(1,1),px(W-2,1),px(1,Hh-2),px(W-2,Hh-2)]; const bg=alpha?[0,0,0]:[0,1,2].map(k=>cs.reduce((s,p)=>s+p[k],0)/4);
        const mask=new Uint8Array(W*Hh); let x0=W,x1=0,y0=Hh,y1=0;
        for(let y=0;y<Hh;y++)for(let x=0;x<W;x++){const i=(y*W+x)*4; const df=Math.abs(d[i]-bg[0])+Math.abs(d[i+1]-bg[1])+Math.abs(d[i+2]-bg[2]); if((alpha?d[i+3]>40:(df>thr&&d[i+3]>40))){mask[y*W+x]=1; if(x<x0)x0=x; if(x>x1)x1=x; if(y<y0)y0=y; if(y>y1)y1=y;}}
        return {mask,W,Hh,x0,x1,y0,y1,d};
      };
      const A=prep(ref,60,false), B=prep(key,30,true);
      if(A.x1<=A.x0||B.x1<=B.x0) return {error:'could not find the figure (crop closer, or the background is not uniform)'};
      const norm=(m)=>{ const w0=m.x1-m.x0+1, h0=m.y1-m.y0+1, s=H/Math.max(w0,h0), w=Math.round(w0*s), hh=Math.round(h0*s); const o=new Uint8Array(H*H); const ox=Math.round((H-w)/2), oy=H-hh;
        for(let y=0;y<H;y++)for(let x=0;x<H;x++){ const sx=Math.floor((x-ox)/s)+m.x0, sy=Math.floor((y-oy)/s)+m.y0; if(sx>=m.x0&&sx<=m.x1&&sy>=m.y0&&sy<=m.y1&&m.mask[sy*m.W+sx]) o[y*H+x]=1; } return o; };
      const a=norm(A), b=norm(B);
      let inter=0, uni=0; for(let i=0;i<a.length;i++){ if(a[i]&&b[i])inter++; if(a[i]||b[i])uni++; }
      // width profile over the figure's own height (the rows that hold any of it), 16 bands top to bottom
      const rows=(m)=>{let r0=H,r1=0; for(let y=0;y<H;y++)for(let x=0;x<H;x++) if(m[y*H+x]){ if(y<r0)r0=y; if(y>r1)r1=y; break; } return [r0,r1]; };
      const [ra0,ra1]=rows(a), [rb0,rb1]=rows(b); const r0=Math.min(ra0,rb0), r1=Math.max(ra1,rb1);
      const bands=[]; for(let k=0;k<16;k++){ const y0=Math.floor(r0+k*(r1-r0+1)/16), y1=Math.floor(r0+(k+1)*(r1-r0+1)/16); let wa=0,wb=0,n=0; for(let y=y0;y<y1;y++){ let ra=0,rb=0; for(let x=0;x<H;x++){ra+=a[y*H+x]; rb+=b[y*H+x];} wa+=ra; wb+=rb; n++; } bands.push({from:+(k/16).toFixed(2),to:+((k+1)/16).toFixed(2),refWidth:+(wa/n/H).toFixed(3),modelWidth:+(wb/n/H).toFixed(3),ratio:wa?+(wb/wa).toFixed(2):null}); }
      // picture 1: silhouettes
      const c=document.createElement('canvas'); c.width=H*3+20; c.height=H+30; const g=c.getContext('2d'); g.fillStyle='#14161a'; g.fillRect(0,0,c.width,c.height);
      const draw=(f,ox)=>{ const im=g.createImageData(H,H); for(let i=0;i<H*H;i++){ const [r,gg,bb]=f(i); im.data[i*4]=r; im.data[i*4+1]=gg; im.data[i*4+2]=bb; im.data[i*4+3]=255; } g.putImageData(im,ox,30); };
      draw(i=>a[i]?[210,210,210]:[30,32,38],0); draw(i=>b[i]?[255,214,107]:[30,32,38],H+10);
      draw(i=>a[i]&&b[i]?[240,240,240]:b[i]?[230,60,60]:a[i]?[60,200,230]:[30,32,38],2*H+20);
      g.font='bold 16px system-ui'; g.fillStyle='#fff'; g.fillText('reference',8,20); g.fillText('model',H+18,20); g.fillText('overlay: red = model only, cyan = reference only',2*H+28,20);
      // picture 2: the photo, the render and a 50% blend, both cut to the figure's bounding box and stretched to the same box
      const w0=A.x1-A.x0+1, h0=A.y1-A.y0+1, s=Math.min(520/w0,400/h0), bw=Math.round(w0*s), bh=Math.round(h0*s);
      const p=document.createElement('canvas'); p.width=bw*3+20; p.height=bh+30; const q=p.getContext('2d'); q.fillStyle='#14161a'; q.fillRect(0,0,p.width,p.height);
      const bx=B.x0, by=B.y0, bww=B.x1-B.x0+1, bhh=B.y1-B.y0+1;
      q.fillStyle='#e8e8ea'; q.fillRect(bw+10,30,bw,bh); q.fillStyle='#14161a';
      q.drawImage(ref,A.x0,A.y0,w0,h0,0,30,bw,bh); q.drawImage(lit,bx,by,bww,bhh,bw+10,30,bw,bh);
      q.drawImage(ref,A.x0,A.y0,w0,h0,2*bw+20,30,bw,bh); q.globalAlpha=0.5; q.drawImage(lit,bx,by,bww,bhh,2*bw+20,30,bw,bh); q.globalAlpha=1;
      q.font='bold 16px system-ui'; q.fillStyle='#fff'; q.fillText('reference photo',8,20); q.fillText('model (CPU raster)',bw+18,20); q.fillText('50% blend',2*bw+28,20);
      window.__p=p; window.__pbox=[bw,bh];
      let mask256=null, edges256=null; if(window.__dump){ const I=await import('/src/index.ts'); const mm=I.normalizeMask(A.mask,A.W,A.Hh,256,4); let s=''; for(let i=0;i<mm.length;i+=8192) s+=String.fromCharCode.apply(null, mm.subarray(i,i+8192)); mask256=btoa(s);
        const gray=new Float32Array(A.W*A.Hh); for(let i=0;i<gray.length;i++) gray[i]=0.299*A.d[i*4]+0.587*A.d[i*4+1]+0.114*A.d[i*4+2];
        const g256=I.normalizeGray(gray,A.mask,A.W,A.Hh,256,4), e256=I.edgeMapFromGray(g256,mm,256); let t=''; for(let i=0;i<e256.length;i+=8192) t+=String.fromCharCode.apply(null, e256.subarray(i,i+8192)); edges256=btoa(t); }
      return { mask256, edges256, iou:+(inter/uni).toFixed(3), bands, picture:c.toDataURL('image/png').split(',')[1], photo:p.toDataURL('image/png').split(',')[1] };
    })()`);
    if (cmp && cmp.picture) {
      const f1 = `${base}.ref.${spec.view}.png`, f2 = `${base}.photo.${spec.view}.png`;
      writeFileSync(f1, Buffer.from(cmp.picture, 'base64'));
      writeFileSync(f2, Buffer.from(cmp.photo, 'base64'));
      if (cmp.mask256) { const ang = await evalJs(`__engine.inspect().viewAngles(${JSON.stringify(spec.view)})`); dump.views.push({ name: spec.view, yaw: ang.yaw, pitch: ang.pitch, mask: cmp.mask256, edges: cmp.edges256 }); }
      const entry = { view: spec.view, silhouetteIoU: cmp.iou, silhouette: f1, photo: f2, widthBands: cmp.bands };
      if (!opts['no-edges']) {
        const ed = await evalJs('window.__edgeCompare(window.__p, window.__pbox[0], window.__pbox[1])');
        if (ed && ed.picture) { const f3 = `${base}.edges.${spec.view}.png`; writeFileSync(f3, Buffer.from(ed.picture, 'base64')); entry.edges = { f1: ed.f1, recall: ed.recall, precision: ed.precision, picture: f3, worstCells: ed.worst }; }
        else entry.edges = { error: JSON.stringify(ed) };
      }
      out.references.push(entry);
    } else out.references.push({ view: spec.view, error: JSON.stringify(cmp) });
  }
  if (opts['dump-masks']) { writeFileSync(resolve(String(opts['dump-masks'])), JSON.stringify(dump)); out.masksFile = resolve(String(opts['dump-masks'])); }
  const ok = out.references.filter((r) => r.silhouetteIoU !== undefined);
  out.referenceSummary = { views: ok.length, meanIoU: ok.length ? +(ok.reduce((s, r) => s + r.silhouetteIoU, 0) / ok.length).toFixed(3) : null, perView: Object.fromEntries(ok.map((r) => [r.view, r.silhouetteIoU])),
    meanEdgeF1: ok.some((r) => r.edges?.f1 !== undefined) ? +(ok.filter((r) => r.edges?.f1 !== undefined).reduce((s, r) => s + r.edges.f1, 0) / ok.filter((r) => r.edges?.f1 !== undefined).length).toFixed(3) : undefined,
    perViewEdgeF1: Object.fromEntries(ok.filter((r) => r.edges?.f1 !== undefined).map((r) => [r.view, r.edges.f1])),
    note: 'bands run top (0) to bottom (1) of the figure; ratio = model width / reference width (1.0 = match). Look at the .photo.<view>.png pictures too: the IoU only sees the outline.' };
  if (ok[0]) out.reference = ok[0];
}
