import { Crowd, STATE } from '../crowd/crowd';
import { UNITS, EXTRA_MODELS, findUnit, type UnitSpec } from '../modeling/registry';
import { lintModel, lintSmoothness, lintSurfaces } from '../modeling/lint';
import { rasterize } from '../modeling/raster';
import { buildModel, type ModelDef, type BuiltModel, buildRestModel } from '../modeling/model';
import type { ParticleWorld } from '../physics/particles';
import type { FluidRenderer } from '../render/fluidRenderer';
import type { OrbitCamera } from '../render/camera';

/**
 * The model inspector ("eyes" for modelling): shows ONE unit large on a neutral studio backdrop and exposes a small API
 * that tools/idev.mjs `inspect` drives to produce contact sheets, close-ups, reference overlays and proportion reports.
 *
 *   ?demo=inspect&unit=legionary[&clip=idle][&phase=0.3][&hide=helmet,shield][&only=torso]
 *
 * Hook: __engine.inspect  (view(name), setView({...}), studio(mode,color), proportions(), parts(), pose(clip, phase), views)
 */

const ORIGIN: [number, number] = [64, 64];
const ROOT_Y = 0;

/**
 * Look at YOUR model: `?demo=inspect&model=<url of an ES module>` (the `idev-engine inspect --model file.mjs` command serves your file and does this). The module's default export (or `model`) is a
 * `ModelDef`, or a function returning one (it may be async), or an object `{ model, lowModel?, clips? }`. It is registered as the unit `user-model` (what `?unit=user-model` and the tools then use).
 * The module may `import ... from 'idev-engine'` (the command maps that name to the package). Returns the unit id.
 */
export async function loadUserModel(url: string): Promise<string> {
  const mod = await import(/* @vite-ignore */ url);
  let v = mod.default ?? mod.model ?? mod.def;
  if (typeof v === 'function') v = await v();
  if (!v) throw new Error(`loadUserModel: ${url} has no default export (or "model") that is a ModelDef, a function returning one, or { model, lowModel?, clips? }`);
  const model = v.model ?? v, clips = v.clips ?? mod.clips ?? [];
  if (!model.parts || !model.joints) throw new Error(`loadUserModel: ${url} did not produce a ModelDef (it needs "parts" and "joints")`);
  const spec: UnitSpec = { id: 'user-model', era: 'modern', role: 'Your model, loaded from ' + url, model, lowModel: v.lowModel ?? model, clips };
  const at = EXTRA_MODELS.findIndex((u) => u.id === spec.id);
  if (at >= 0) EXTRA_MODELS[at] = spec; else EXTRA_MODELS.push(spec);
  return spec.id;
}

export interface InspectView { yaw: number; pitch: number; dist: number; ty: number; fov?: number; label: string; /** Where the camera looks in x and z, relative to the model origin (default 0: models are centred; a long gun whose origin is its grip is not). */ tx?: number; tz?: number }

export class Inspector {
  crowd!: Crowd;
  def!: ModelDef;
  built!: BuiltModel;
  private frameBuilt!: BuiltModel;
  unitId = '';
  /** metres per lattice cell (the engine's scale) */
  readonly cell = 0.5;
  /** bounds of the body only (weapon and off-hand items excluded) - used for framing and proportions */
  bounds = { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 };
  /** bounds of everything */
  allBounds = { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 };
  views: Record<string, InspectView> = {};

  private constructor(private device: GPUDevice, private world: ParticleWorld, private fluid: FluidRenderer, private camera: OrbitCamera) {}

  private infoEl?: HTMLDivElement;
  private infoOn = true;
  /** Facts about the model on screen: counts, size in metres, memory, the heaviest parts. */
  info() {
    const b = buildModel(this.def, { weld: true }), bb = this.allBounds, m = this.cell, tris = b.indexCount / 3;   // as the renderer holds it: shared corners welded
    const perPart = this.def.parts.length <= 120 ? this.def.parts.map((p) => ({ name: p.name, tris: Math.round(buildModel({ name: 'p', joints: this.def.joints, parts: [p] }).indexCount / 3) })).sort((x, y) => y.tris - x.tris) : [];
    return {
      unit: this.unitId, model: this.def.name, triangles: tris, vertices: b.vertexCount, parts: this.def.parts.length, joints: b.jointNames.length,
      skinned: !!b.skin && b.skin.some((w) => w !== 0),
      sizeMetres: [+((bb.maxX - bb.minX) * m).toFixed(2), +((bb.maxY - bb.minY) * m).toFixed(2), +((bb.maxZ - bb.minZ) * m).toFixed(2)],
      memoryKB: Math.round((b.vertexCount * 32 + b.indexCount * 4 + (b.skin ? b.vertexCount * 8 : 0)) / 1024),
      heaviestParts: perPart.slice(0, 8),
    };
  }
  /** Show or hide the on-screen info panel (the viewer keeps it on; the contact-sheet tool turns it off). */
  setInfo(on: boolean) { this.infoOn = on; this.showInfo(); }
  /** The on-screen panel (key I) and the wireframe overlay (key W). */
  private showInfo() {
    if (typeof document === 'undefined') return;
    if (!this.infoEl) {
      const el = this.infoEl = document.createElement('div');
      el.style.cssText = 'position:fixed;left:12px;top:12px;max-width:340px;padding:10px 12px;background:rgba(14,16,20,0.82);color:#dfe6ee;font:12px/1.5 ui-monospace,Consolas,monospace;border:1px solid #3a4452;border-radius:6px;z-index:30;pointer-events:none;white-space:pre';
      document.body.appendChild(el);
      window.addEventListener('keydown', (e) => {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
        if (e.key === 'w' || e.key === 'W') { this.crowd.wireframe = !this.crowd.wireframe; this.showInfo(); }
        else if (e.key === 'i' || e.key === 'I') { this.infoOn = !this.infoOn; this.showInfo(); }
      });
    }
    this.infoEl.style.display = this.infoOn ? 'block' : 'none';
    if (!this.infoOn) return;
    const i = this.info(), f = (n: number) => n.toLocaleString('en-GB');
    this.infoEl.textContent = [
      i.unit + '   (' + i.model + ')',
      f(i.triangles) + ' triangles, ' + f(i.vertices) + ' vertices',
      i.parts + ' parts, ' + i.joints + ' joints' + (i.skinned ? ', skinned' : ''),
      i.sizeMetres[0] + ' x ' + i.sizeMetres[1] + ' x ' + i.sizeMetres[2] + ' m (w x h x d)',
      'about ' + f(i.memoryKB) + ' KB of mesh',
      ...(i.heaviestParts.length ? ['heaviest parts:', ...i.heaviestParts.slice(0, 6).map((p) => '  ' + p.name.padEnd(22) + f(p.tris))] : []),
      '',
      'W wireframe ' + (this.crowd.wireframe ? '[on]' : '[off]') + '   I info   H hide text',
    ].join(String.fromCharCode(10));
  }

  static async create(device: GPUDevice, world: ParticleWorld, fluid: FluidRenderer, camera: OrbitCamera, q: URLSearchParams): Promise<Inspector> {
    const r = new Inspector(device, world, fluid, camera);
    await r.setup({
      unit: q.get('unit') ?? 'legionary',
      clip: q.get('clip') ?? 'idle',
      phase: Number(q.get('phase') ?? 0.1),
      hide: (q.get('hide') ?? '').split(',').filter(Boolean),
      only: (q.get('only') ?? '').split(',').filter(Boolean),
    });
    return r;
  }

  private whole!: ModelDef;
  /** The untinted model while `tint` is on. */
  private plain: ModelDef | null = null;
  /** Build (or rebuild) the subject. `hide` / `only` match part names OR joint names. */
  private last: { unit: string; clip?: string; phase?: number; hide?: string[]; only?: string[]; lod?: boolean } = { unit: 'legionary' };
  async setup(o: { unit: string; clip?: string; phase?: number; hide?: string[]; only?: string[]; lod?: boolean; def?: ModelDef }) {
    const spec = findUnit(o.unit) ?? UNITS[0];
    this.unitId = spec.id;
    this.last = { unit: o.unit, clip: o.clip, phase: o.phase, hide: o.hide, only: o.only, lod: o.lod };
    const whole = o.def ?? (o.lod ? spec.lowModel : spec.model);
    let def = whole;
    const hide = o.hide ?? [], only = o.only ?? [];
    if (hide.length || only.length) {
      def = {
        name: def.name, joints: def.joints,
        parts: def.parts.filter((p) => {
          const match = (l: string[]) => l.includes(p.name) || l.includes(p.joint) || (p.mirrorTo !== undefined && l.includes(p.mirrorTo));
          return (only.length === 0 || match(only)) && !match(hide);
        }),
      };
    }
    this.whole = whole;
    this.def = def;
    this.built = buildModel(def);
    this.frameBuilt = hide.length || only.length ? buildModel(whole) : this.built;   // cameras frame the whole unit even when parts are isolated
    // drop the previous crowd, if any
    const fl = this.fluid.crowds;
    const idx = this.crowd ? fl.indexOf(this.crowd) : -1;
    if (idx >= 0) fl.splice(idx, 1);
    this.crowd = await Crowd.create(this.device, this.world, def, def, spec.clips, 64);
    this.fluid.crowds.push(this.crowd);
    this.pose(o.clip ?? 'idle', o.phase ?? 0.1);
    this.computeBounds();
    this.defineViews();
    this.world.clearParticles();
    this.fluid.studio = { mode: 1, color: [0.22, 0.23, 0.25] };
    this.fluid.shadowFocus = { center: [ORIGIN[0], 2, ORIGIN[1]], radius: 14 };
    for (const id of ['hud', 'back', 'caption']) { const el = document.getElementById(id); if (el) el.style.display = 'none'; }
    this.view('front');
    this.showInfo();
  }

  /**
   * Live preview: import the unit's builder module FRESH from the dev server (so an edit to its file shows) and rebuild the subject in place, keeping the
   * unit, hide/only and clip. The dev server (live session) gives every relative import of that module the same `?v=` stamp, so the helpers under it (lowpoly.ts, decals.ts, ...) are re-evaluated too: an edit anywhere in src/modeling shows without a page reload. Only works through `tools/live.mjs` (Vite plugin idev-fresh-chain). Returns the part count.
   */
  async hotReload(): Promise<number> {
    const spec = findUnit(this.unitId);
    if (!spec?.hot) throw new Error(this.unitId + ' has no hot builder (UnitSpec.hot)');
    const mod = await import(/* @vite-ignore */ spec.hot.module + '?v=' + Date.now());
    const def: ModelDef = mod[spec.hot.make]();
    await this.setup({ ...this.last, def });
    return def.parts.length;
  }

  clipNames(): string[] {
    return (findUnit(this.unitId)?.clips ?? []).map((c) => c.name);
  }

  /** Show a clip at a phase (0..1) - a frozen pose. */
  pose(clip: string | number, phase: number) {
    const names = this.clipNames();
    const id = typeof clip === 'number' ? clip : Math.max(0, names.indexOf(clip));
    this.crowd.count = 0;
    this.crowd.spawn([{ x: ORIGIN[0], z: ORIGIN[1], y: ROOT_Y, heading: 0, team: 0, state: STATE.preview, clip: id, phase }]);
  }

  /** Vertices are stored relative to their joint pivot: this returns each joint pivot in model (rest-pose) space. */
  private jointRest(): [number, number, number][] {
    const sk = this.built.skeleton;
    return this.built.jointNames.map((_, j) => { let i = j, x = 0, y = 0, z = 0; while (i >= 0) { x += sk[i * 4]; y += sk[i * 4 + 1]; z += sk[i * 4 + 2]; i = sk[i * 4 + 3]; } return [x, y, z]; });
  }

  private computeBounds() {
    const f = new Float32Array(this.frameBuilt.vertices), u = new Uint32Array(this.frameBuilt.vertices);
    const mk = () => ({ minX: 1e9, maxX: -1e9, minY: 1e9, maxY: -1e9, minZ: 1e9, maxZ: -1e9 });
    const all = mk(), body = mk();
    const held = this.frameBuilt.jointNames.map((n) => n === 'weapon' || n === 'offhand' || n === 'prop');
    const jr = this.jointRest();
    for (let i = 0; i < this.frameBuilt.vertexCount; i++) {
      const jj = u[i * 8 + 7] & 255;
      const x = f[i * 8] + jr[jj][0], y = f[i * 8 + 1] + jr[jj][1], z = f[i * 8 + 2] + jr[jj][2];
      for (const b of held[u[i * 8 + 7] & 255] ? [all] : [all, body]) {
        if (x < b.minX) b.minX = x; if (x > b.maxX) b.maxX = x;
        if (y < b.minY) b.minY = y; if (y > b.maxY) b.maxY = y;
        if (z < b.minZ) b.minZ = z; if (z > b.maxZ) b.maxZ = z;
      }
    }
    this.allBounds = all;
    this.bounds = body.maxY > body.minY ? body : all;
  }

  /** Standard camera presets, framed from the model's own bounds. */
  private defineViews() {
    const b = this.bounds, H = b.maxY - b.minY, mid = (b.minY + b.maxY) / 2;
    // each view is defined by the vertical extent (in cells) it must fit; the distance follows from the camera's field of view
    const k = 1 / (2 * Math.tan(this.camera.fov / 2));
    const ox = (b.minX + b.maxX) / 2, oz = (b.minZ + b.maxZ) / 2;      // the middle of the model: its origin may be at one end (a rifle's grip)
    const v = (label: string, yaw: number, pitch: number, frame: number, ty: number, fov?: number): InspectView => ({ label, yaw, pitch, dist: frame * k, ty: ty + ROOT_Y, fov, tx: ox, tz: oz });
    // wide models (a car is longer than it is tall) must fit in every view: frame by the larger of the height and the extent seen from that side
    const sx = b.maxX - b.minX, sz = b.maxZ - b.minZ;
    const full = Math.max(H, sx) * 1.22, fullSide = Math.max(H, sz) * 1.22, fullQ = Math.max(H, Math.hypot(sx, sz) * 0.85) * 1.22, fullTop = Math.max(sx, sz, H) * 1.1;
    const deeper = (w: InspectView, d: number): InspectView => ({ ...w, dist: w.dist + d });
    const jr = this.jointRest(), jn = this.built.jointNames;
    const jy = (n: string, d: number) => { const i = jn.indexOf(n); return i < 0 ? d : jr[i][1]; };
    this.views = {
      // the camera orbits the middle of the model: the near end of a long model (a car's nose) would be right in front of the lens, so back off by half its depth
      front: deeper(v('front', 0, 0.02, full, mid), sz / 2),
      back: deeper(v('back', Math.PI, 0.02, full, mid), sz / 2),
      left: deeper(v('left', Math.PI / 2, 0.02, fullSide, mid), sx / 2),
      right: deeper(v('right', -Math.PI / 2, 0.02, fullSide, mid), sx / 2),
      q1: v('3/4 front L', 0.7, 0.14, fullQ, mid),
      q2: v('3/4 front R', -0.7, 0.14, fullQ, mid),
      q3: v('3/4 back', Math.PI - 0.7, 0.14, fullQ, mid),
      top: v('top', 0.0, 1.35, fullTop * 0.8, mid),
      head: v('head', 0.35, 0.05, H * 0.27, jy('head', b.maxY - H * 0.2) + H * 0.09),
      headFront: v('head front', 0, 0.02, H * 0.2, jy('head', b.maxY - H * 0.2) + H * 0.08),
      headBack: v('head back', Math.PI, 0.05, H * 0.22, jy('head', b.maxY - H * 0.2) + H * 0.08),
      headSide: v('head side', -Math.PI / 2, 0.02, H * 0.25, jy('head', b.maxY - H * 0.2) + H * 0.08),
      torso: v('torso', 0.45, 0.08, H * 0.42, jy('spine', b.minY + H * 0.6) + H * 0.12),
      legs: v('legs/feet', 0.5, 0.05, H * 0.5, jy('legL_l', b.minY + H * 0.22) - H * 0.02),
      hands: v('weapon side', -1.1, 0.05, H * 0.5, jy('armL_u', b.minY + H * 0.7) - H * 0.1),
    };
    // close-ups of a hand on a skeleton with a `wrist` joint (the first-person arm): orbiting a point just beyond the wrist
    const wi = jn.indexOf('wrist');
    if (wi >= 0) {
      const [wx, wy, wz] = jr[wi], hv = (label: string, yaw: number, pitch: number, frame = 0.5): InspectView => ({ label, yaw, pitch, dist: frame * k, ty: wy + ROOT_Y, tx: wx, tz: wz + 0.17 });
      Object.assign(this.views, { handTop: hv('hand top', 0, 1.45), handFront: hv('hand front', Math.PI * 0.85, 0.3), handSide: hv('hand side', -Math.PI / 2, 0.05), handPalm: hv('palm', 0.4, -1.2), handQ: hv('hand 3/4', 0.9, 0.55), handQ2: hv('hand 3/4 back', -0.9, 0.5) });
    }
  }

  private baseFov = 0;
  private cur: InspectView = { yaw: 0, pitch: 0, dist: 10, ty: 2, label: '' };
  /** Place the camera (orbit parameters) with a tiny near plane so close-ups are not clipped. */
  setView(o: Partial<InspectView>) {
    const v = this.cur = { ...this.cur, ...o };
    const cp = Math.cos(v.pitch);
    const target: [number, number, number] = [ORIGIN[0] + (v.tx ?? 0), v.ty, ORIGIN[1] + (v.tz ?? 0)];
    const eye: [number, number, number] = [target[0] + v.dist * cp * Math.sin(v.yaw), target[1] + v.dist * Math.sin(v.pitch), target[2] + v.dist * cp * Math.cos(v.yaw)];
    const c = this.camera;
    c.yaw = v.yaw; c.pitch = v.pitch; c.distance = v.dist; c.target = target;
    void eye;   // plain orbit (not `override`), so dragging the mouse still rotates the model; the inspector only needs a tiny near plane and a close minimum distance
    if (!this.baseFov) this.baseFov = c.fov; c.fov = v.fov ?? this.baseFov; c.nearPlane = 0.04; c.minDistance = 1;
  }
  view(name: string) {
    const v = this.views[name];
    if (!v) throw new Error('unknown view ' + name + ' (have ' + Object.keys(this.views).join(', ') + ')');
    this.setView(v);
    return v.label;
  }

  /** Camera angles of a named view (what `rasterize` needs). */
  viewAngles(name: string): { yaw: number; pitch: number } {
    const v = this.views[name];
    if (!v) throw new Error('unknown view ' + name);
    return { yaw: v.yaw, pitch: v.pitch };
  }

  /** The named view drawn by the CPU rasteriser (exact silhouette, transparent background) as a PNG data URL: what `inspect --ref` measures against. */
  rasterPng(name: string, size = 512, fov = 0): string {
    const v = this.views[name];
    if (!v) throw new Error('unknown view ' + name + ' (have ' + Object.keys(this.views).join(', ') + ')');
    const r = rasterize(this.def, { yaw: v.yaw, pitch: v.pitch, fov }, size);
    const c = document.createElement('canvas');
    c.width = r.width; c.height = r.height;
    c.getContext('2d')!.putImageData(new ImageData(r.rgba, r.width, r.height), 0, 0);
    return c.toDataURL('image/png');
  }

  /**
   * FRONT, SIDE and TOP of the model, orthographic and to ONE common scale, with its width, height and depth written on them and a grid line every cell (heavier at the model's origin):
   * the quickest way to check a shape you wrote in code. Returns the sheet as a PNG data URL and the measurements (cells; 1 cell = 0.5 m). `inspect --views ortho` calls it.
   */
  orthoSheet(px = 420): { png: string; size: [number, number, number]; metres: [number, number, number]; min: [number, number, number]; max: [number, number, number] } {
    const b = buildRestModel(this.def), f = new Float32Array(b.vertices);
    const min: [number, number, number] = [1e9, 1e9, 1e9], max: [number, number, number] = [-1e9, -1e9, -1e9];
    for (let i = 0; i < b.vertexCount; i++) for (let a = 0; a < 3; a++) { min[a] = Math.min(min[a], f[i * 8 + a]); max[a] = Math.max(max[a], f[i * 8 + a]); }
    const size = [0, 1, 2].map((a) => max[a] - min[a]) as [number, number, number];
    const k = px / (Math.max(...size) || 1);                     // pixels per cell, the same in all three panels
    const pad = 46, gap = 16, round = (v: number) => +v.toFixed(2);
    // across / up: which model axis runs to the right and upwards on screen, and its direction
    const views = [
      { title: 'front (looking along -Z)', yaw: 0, pitch: 0, across: 0, ax: 1, up: 1, uy: 1 },
      { title: 'side (front +Z to the right)', yaw: -Math.PI / 2, pitch: 0, across: 2, ax: 1, up: 1, uy: 1 },
      { title: 'top (front +Z at the bottom)', yaw: 0, pitch: Math.PI / 2 - 1e-4, across: 0, ax: 1, up: 2, uy: -1 },
    ];
    const panels = views.map((v) => ({ v, w: Math.max(1, Math.round(size[v.across] * k)), h: Math.max(1, Math.round(size[v.up] * k)) }));
    const c = document.createElement('canvas');
    c.width = panels.reduce((n, p) => n + Math.max(p.w, 180) + pad + gap, gap);
    c.height = Math.max(...panels.map((p) => p.h)) + pad * 2 + 24;
    const g = c.getContext('2d')!;
    g.fillStyle = '#5b6270'; g.fillRect(0, 0, c.width, c.height);
    let left = gap;
    const floor = c.height - pad;
    for (const p of panels) {
      const { v, w, h } = p, x0 = left + pad, y0 = floor - h;
      const axis = 'XYZ';
      g.font = 'bold 13px system-ui'; g.fillStyle = '#fff'; g.fillText(v.title, x0, 18);
      // grid: one line per cell (every 5 or 10 cells for big models), the origin line heavier
      const step = k >= 8 ? 1 : k >= 1.6 ? 5 : 10;
      const X = (m: number) => x0 + (m - min[v.across]) * k;
      const Y = (m: number) => (v.uy > 0 ? floor - (m - min[v.up]) * k : y0 + (m - min[v.up]) * k);
      const line = (x1: number, y1: number, x2: number, y2: number, style: string) => { g.strokeStyle = style; g.beginPath(); g.moveTo(Math.round(x1) + 0.5, Math.round(y1) + 0.5); g.lineTo(Math.round(x2) + 0.5, Math.round(y2) + 0.5); g.stroke(); };
      for (let m = Math.ceil(min[v.across] / step) * step; m <= max[v.across]; m += step) line(X(m), y0, X(m), floor, m === 0 ? '#c3cad8' : '#707887');
      for (let m = Math.ceil(min[v.up] / step) * step; m <= max[v.up]; m += step) line(x0, Y(m), x0 + w, Y(m), m === 0 ? '#c3cad8' : '#707887');
      // the model: the rasteriser fits its longer side to `size - 8` pixels and centres it across, resting on the bottom
      const side = Math.max(w, h) + 8, r = rasterize(this.def, { yaw: v.yaw, pitch: v.pitch }, side);
      const tmp = document.createElement('canvas'); tmp.width = r.width; tmp.height = r.height;
      tmp.getContext('2d')!.putImageData(new ImageData(r.rgba, r.width, r.height), 0, 0);
      const [bx0, by0, bx1, by1] = r.bbox;
      g.drawImage(tmp, bx0, by0, bx1 - bx0 + 1, by1 - by0 + 1, x0, y0, w, h);
      // dimensions
      g.font = '12px system-ui'; g.fillStyle = '#ffd66b';
      line(x0, floor + 10, x0 + w, floor + 10, '#ffd66b'); line(x0, floor + 6, x0, floor + 14, '#ffd66b'); line(x0 + w, floor + 6, x0 + w, floor + 14, '#ffd66b');
      g.textAlign = 'center'; g.fillText(`${axis[v.across]} ${round(size[v.across])} (${round(size[v.across] / 2)} m)`, x0 + w / 2, floor + 28); g.textAlign = 'left';
      line(x0 - 10, y0, x0 - 10, floor, '#ffd66b'); line(x0 - 14, y0, x0 - 6, y0, '#ffd66b'); line(x0 - 14, floor, x0 - 6, floor, '#ffd66b');
      g.save(); g.translate(x0 - 18, y0 + h / 2); g.rotate(-Math.PI / 2); g.textAlign = 'center'; g.fillText(`${axis[v.up]} ${round(size[v.up])} (${round(size[v.up] / 2)} m)`, 0, 0); g.restore();
      left += Math.max(w, 180) + pad + gap;
    }
    return { png: c.toDataURL('image/png'), size: size.map(round) as [number, number, number], metres: size.map((v) => round(v / 2)) as [number, number, number], min: min.map(round) as [number, number, number], max: max.map(round) as [number, number, number] };
  }

  /** 0 = normal world, 1 = studio, 2 = key (flat backdrop, for silhouettes). */
  studio(mode: 0 | 1 | 2, color?: [number, number, number]) {
    this.fluid.studio = { mode, color: color ?? (mode === 2 ? [0.5, 0.5, 0.5] : [0.22, 0.23, 0.25]) };
  }

  /**
   * The labelled part sheet: give every part its own flat colour (no pattern, no painted vertices; a mirrored pair shares one) and return the legend `[{ name, joint, color, mirrored }]`
   * so the sheet can say which colour is which part. `tint(false)` restores the model. Keeps hide / only / clip / phase.
   */
  async tint(on = true): Promise<{ name: string; joint: string; color: string; mirrored: boolean }[]> {
    if (!on) { if (this.plain) { const src = this.plain; this.plain = null; await this.setup({ ...this.last, def: src }); } return []; }
    const src = this.plain ?? this.whole;
    this.plain = src;
    const hex = (h: number, s: number, l: number) => {
      const a = s * Math.min(l, 1 - l), f = (n: number) => { const k = (n + h * 12) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
      return (f(0) << 16) | (f(8) << 8) | f(4);
    };
    const parts = src.parts.map((p, i) => ({ ...p, pattern: undefined, colors: undefined, color: hex((i * 0.381966) % 1, i % 2 ? 0.8 : 0.55, 0.38 + (i % 3) * 0.1) }));
    await this.setup({ ...this.last, def: { ...src, parts } });
    const shown = new Set(this.def.parts.map((p) => p.name));
    return parts.filter((p) => shown.has(p.name)).map((p) => ({ name: p.name, joint: p.joint, color: '#' + p.color.toString(16).padStart(6, '0'), mirrored: p.mirrorTo !== undefined }));
  }

  parts(): { name: string; joint: string; shape: string; size: number[]; color: string }[] {
    return this.def.parts.map((p) => ({ name: p.name, joint: p.joint, shape: p.shape, size: p.size, color: '#' + p.color.toString(16).padStart(6, '0') }));
  }
  /**
   * Proportions in metres + fractions of body height, checked against typical adult human ranges, computed from the
   * part list (rest pose; every part is measured from its own built mesh).
   * "Body height" = soles to the top of the head WITHOUT crests / plumes / spikes and without held items.
   * Also returns a per-part table (centre height, size in metres) so oversized pieces are easy to spot.
   */
  proportions() {
    const names = this.built.jointNames, jr = this.jointRest(), m = this.cell;
    const HELD = new Set(['weapon', 'offhand', 'prop']);
    const ORNAMENT = /crest|plume|knob|feather|horn|spike|banner|flag/i;
    interface Row { name: string; joint: string; cx: number; cy: number; cz: number; w: number; h: number; d: number; rot: boolean }
    const rows: Row[] = [];
    // measure every part from its OWN built mesh (handles lathes, arcs, rotations and mirrors exactly)
    for (const p of this.def.parts) {
      const bm = buildModel({ name: 'probe', joints: this.def.joints, parts: [p] });
      const f = new Float32Array(bm.vertices), u = new Uint32Array(bm.vertices);
      const per = new Map<number, { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number }>();
      for (let i = 0; i < bm.vertexCount; i++) {
        const jj = u[i * 8 + 7] & 255;
        const x = f[i * 8] + jr[jj][0], y = f[i * 8 + 1] + jr[jj][1], z = f[i * 8 + 2] + jr[jj][2];
        const q = per.get(jj) ?? { x0: 1e9, x1: -1e9, y0: 1e9, y1: -1e9, z0: 1e9, z1: -1e9 };
        q.x0 = Math.min(q.x0, x); q.x1 = Math.max(q.x1, x); q.y0 = Math.min(q.y0, y); q.y1 = Math.max(q.y1, y); q.z0 = Math.min(q.z0, z); q.z1 = Math.max(q.z1, z);
        per.set(jj, q);
      }
      for (const [jj, q] of per) rows.push({ name: p.name + (names[jj] !== p.joint ? ' (mirror)' : ''), joint: names[jj], cx: (q.x0 + q.x1) / 2, cy: (q.y0 + q.y1) / 2, cz: (q.z0 + q.z1) / 2, w: q.x1 - q.x0, h: q.y1 - q.y0, d: q.z1 - q.z0, rot: false });
    }
    const body = rows.filter((r) => !HELD.has(r.joint));
    const top = (r: Row) => r.cy + r.h / 2, bot = (r: Row) => r.cy - r.h / 2;
    const feet = Math.min(...body.map(bot));
    const crown = Math.max(...body.filter((r) => !ORNAMENT.test(r.name)).map(top));
    const peak = Math.max(...body.map(top));
    const H = crown - feet;
    const fr = (y: number) => (y - feet) / H;
    const checks: { name: string; value: number; unit: string; ref?: [number, number]; ok?: boolean; note?: string }[] = [];
    const add = (name: string, value: number, unit: string, ref?: [number, number], note?: string) =>
      checks.push({ name, value: +value.toFixed(3), unit, ref, ok: ref ? value >= ref[0] && value <= ref[1] : undefined, note });
    add('body height (soles to crown)', H * m, 'm', [1.65, 1.9], 'without crest/plume');
    add('crest/plume extra height', (peak - crown) * m, 'm');
    add('width (body incl. armour)', (Math.max(...body.map((r) => r.cx + r.w / 2)) - Math.min(...body.map((r) => r.cx - r.w / 2))) * m, 'm');
    const headRows = body.filter((r) => r.joint === 'head' && !ORNAMENT.test(r.name) && !/neck/i.test(r.name));
    if (headRows.length) {
      const ht = Math.max(...headRows.map(top)), hb = Math.min(...headRows.map(bot));
      add('head height (incl. helmet) / body height', (ht - hb) / H, 'frac', [0.12, 0.16], 'a bare head is ~0.13; helmets add a little');
      add('head width (incl. helmet)', (Math.max(...headRows.map((r) => r.cx + r.w / 2)) - Math.min(...headRows.map((r) => r.cx - r.w / 2))) * m, 'm', [0.17, 0.27], 'real heads are ~0.15 wide, helmets ~0.22-0.25');
    }
    const jy = (n: string) => { const i = names.indexOf(n); return i < 0 ? NaN : jr[i][1]; };
    for (const [n, label, ref] of [['legL_u', 'hip joint height', [0.46, 0.56]], ['legL_l', 'knee height', [0.24, 0.32]], ['armL_u', 'shoulder joint height', [0.78, 0.86]], ['armL_l', 'elbow height', [0.60, 0.68]], ['head', 'neck/head pivot height', [0.80, 0.88]]] as [string, string, [number, number]][]) {
      const y = jy(n);
      if (!Number.isNaN(y)) add(label + ' (' + n + ')', fr(y), 'frac of height', ref);
    }
    const sh = jy('armL_u');
    const armL = jr[names.indexOf('armL_u')], armR = jr[names.indexOf('armR_u')];
    if (armL && armR) add('shoulder joint spacing', Math.abs(armR[0] - armL[0]) * m, 'm', [0.30, 0.42]);
    const legL = jr[names.indexOf('legL_u')], legR = jr[names.indexOf('legR_u')];
    if (legL && legR) add('hip joint spacing', Math.abs(legR[0] - legL[0]) * m, 'm', [0.16, 0.26]);
    const wr = body.filter((r) => r.joint === 'armL_l' && !/hand|gauntlet|glove|fist/i.test(r.name));
    if (wr.length && !Number.isNaN(sh)) add('arm length (shoulder to lowest forearm part)', (sh - Math.min(...wr.map(bot))) * m, 'm', [0.55, 0.78]);
    const flags = checks.filter((c) => c.ok === false).map((c) => `${c.name} = ${c.value} ${c.unit} (typical ${c.ref![0]}-${c.ref![1]})`);
    const table = rows.map((r) => ({ part: r.name, joint: r.joint, centreHeightFrac: +fr(r.cy).toFixed(2), w_m: +(r.w * m).toFixed(2), h_m: +(r.h * m).toFixed(2), d_m: +(r.d * m).toFixed(2), rotated: r.rot }));
    const lint = lintModel(this.def);
    const surfaces = lintSurfaces(this.def).slice(0, 30).map((s) => ({ ...s, at: s.at.map((v) => +v.toFixed(2)) }));
    const smoothness = lintSmoothness(this.def).filter((s) => !/rim|twig/.test(s.part)).slice(0, 12).map(({ part, direction, line, index, bendDegrees, at }) => ({ part, direction, line, index, bendDegrees, at }));
    return { info: this.info(), smoothness, surfaces, unit: this.unitId, bodyHeightCells: +H.toFixed(2), checks, flags, lint: { warnings: lint.filter((i) => i.severity === 'warn').slice(0, 30), exposedEnds: lint.filter((i) => i.severity === 'info').length }, parts: table };
  }
}
