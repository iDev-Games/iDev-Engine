// LONG DRIVE through the endless world: an autopilot (pure pursuit) drives the longest chain of generated roads that crosses a region border, starting at one end,
// and reports whether it arrived, how often the terrain window scrolled, the worst frame time, how often it had to be put back on the road (resets) and the slow frames per second.
//   node tools/idev.mjs eval "$(cat tools/world-drive.js)" --page examples/world.html --timeout 400000 --wait 1000
// Needs __example.{gen,terrain,car,placeCar,setMode,waterDepth,oaks,birches,spruces,logs}. Takes about a minute. Result: JSON in .result (progress 0.99+ and arrived: true = passed).
(async()=>{const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));await sleep(3500);const e=__example,g=e.gen,T=e.terrain;const out={};
// the longest road that crosses a region border
const R=g.o.region;const reg=(p)=>Math.floor(p[0]/R)+','+Math.floor(p[1]/R);
let best=null;const rs=g.roads().filter(r=>r.length>120);const dd=(p,q)=>Math.hypot(p[0]-q[0],p[1]-q[1]);
for(const A of rs)for(const B of rs){if(A===B)continue;const ends=[[A[A.length-1],B[0],false],[A[A.length-1],B[B.length-1],true]];for(const [pa,pb,rev] of ends){if(dd(pa,pb)<4&&reg(A[0])!==reg(B[rev?0:B.length-1])){const c=[...A,...(rev?[...B].reverse():B)];if(!best||c.length>best.length)best=c}}}
if(!best)return JSON.stringify({error:'no road across a region border'});
out.roadLen=best.length;out.from=[...best[0]].map(Math.round);out.to=[...best[best.length-1]].map(Math.round);
// start the car on its start, facing along it; make sure the world around is made first
const h0=Math.atan2(best[6][0]-best[0][0],best[6][1]-best[0][1]);
g.prepare(best[0][0],best[0][1],2,25);
e.setMode('drive');e.placeCar(best[0][0],best[0][1],h0);
const o0=[...T.origin];let scrolls=0,lastO=[...T.origin],minFps=1e9,frames=0,t0=performance.now(),tf=t0,stuck=0,idx=0,maxIdx=0,dist=0,lastPos=[best[0][0],best[0][1]];
const t1=performance.now();
let regionsSeen=new Set([reg(best[0])]);const slow=[];let lastN=g.regions.size;
while(performance.now()-t1<170000){
  const c=e.car.chassis,p=c.position,q=c.quaternion;
  const fx=2*(q[0]*q[2]+q[3]*q[1]),fz=1-2*(q[0]*q[0]+q[1]*q[1]),ch=Math.atan2(fx,fz);
  // nearest road sample ahead, then a point 22 samples further
  let bi=idx,bd=1e18;for(let i=Math.max(0,idx-5);i<Math.min(best.length,idx+40);i++){const d=(best[i][0]-p[0])**2+(best[i][1]-p[2])**2;if(d<bd){bd=d;bi=i}}
  idx=bi;maxIdx=Math.max(maxIdx,idx);const tp=best[Math.min(best.length-1,idx+14)];
  let err=Math.atan2(tp[0]-p[0],tp[1]-p[2])-ch;err=Math.atan2(Math.sin(err),Math.cos(err));
  const sp=e.car.speed;const want=Math.abs(err)>0.5?12:Math.abs(err)>0.25?22:34;
  e.car.drive(sp<want?1:0,Math.max(-1,Math.min(1,-err*1.6)),sp>want+8?0.4:0);
  regionsSeen.add(reg([p[0],p[2]]));
  if(T.origin[0]!==lastO[0]||T.origin[1]!==lastO[1]){scrolls++;lastO=[...T.origin]}
  const now=performance.now();frames++;const nn=g.regions.size;const dt=now-tf;tf=now;if(dt>0&&frames>30)minFps=Math.min(minFps,1000/dt);
  if(dt>45&&frames>30)slow.push({at:Math.round((now-t1)/1000),dt:Math.round(dt),scrolled:T.origin[0]!==lastO[0]||T.origin[1]!==lastO[1],regionsNow:nn,madeSince:nn-lastN});lastN=nn;
  dist+=Math.hypot(p[0]-lastPos[0],p[2]-lastPos[1]);lastPos=[p[0],p[2]];
  if(Math.abs(sp)<1.2){stuck+=dt}else stuck=0;
  if(stuck>6000&&(out.resets=(out.resets||0))<6){out.resets++;const j=Math.min(best.length-2,idx+2);e.placeCar(best[j][0],best[j][1],Math.atan2(best[j+1][0]-best[j][0],best[j+1][1]-best[j][1]));stuck=0;continue}
  if(stuck>6000){out.stuckAt=[Math.round(p[0]),Math.round(p[2])];out.diag={err:+err.toFixed(2),sp:+sp.toFixed(2),idx,len:best.length,tp:tp.map(Math.round),up:+(1-2*(q[0]*q[0]+q[2]*q[2])).toFixed(2),ground:+(p[1]-T.heightAt(p[0],p[2])).toFixed(2),trees:[e.oaks,e.birches,e.spruces].map(f=>f.near(p[0],p[2],14).map(n=>({d:Math.round(Math.hypot(n.x-p[0],n.z-p[2])),s:+n.scale.toFixed(2)}))),slope:+(Math.hypot(...T.normalAt(p[0],p[2]).slice(0,1))).toFixed(2),logs:e.logs.length,water:+e.waterDepth(p[0],p[2]).toFixed(2)};break}
  if(idx>=best.length-3){out.arrived=true;break}
  await new Promise(r=>requestAnimationFrame(r));
}
const bySec={};for(const s of slow)bySec[s.at]=(bySec[s.at]||0)+1;out.slowBySec=bySec;out.slowMax=Math.max(0,...slow.map(s=>s.dt));out.progress=+(maxIdx/best.length).toFixed(3);out.scrolls=scrolls;out.minFps=+minFps.toFixed(1);out.seconds=+((performance.now()-t1)/1000).toFixed(1);out.dist=Math.round(dist);
out.regions=[...regionsSeen];out.originMoved=[T.origin[0]-o0[0],T.origin[1]-o0[1]];
const p=e.car.chassis.position;out.carGround=+(p[1]-T.heightAt(p[0],p[2])).toFixed(2);
return JSON.stringify(out)})()
