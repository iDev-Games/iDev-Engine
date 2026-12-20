import { Mesh, type Object3D } from './sceneMesh';

type Q4 = [number, number, number, number];

export interface AnimationTrack {
  /** The node this track moves. */
  target: Object3D;
  path: 'translation' | 'rotation' | 'scale' | 'weights';
  /** Values per key for a 'weights' track: the number of morph targets of the meshes under `target`. */
  stride?: number;
  /** Keyframe times in seconds, ascending. */
  times: Float32Array;
  /** 3 floats per key (translation / scale), 4 (rotation quaternion x, y, z, w) or `stride` (morph weights). */
  values: Float32Array;
  interpolation: 'LINEAR' | 'STEP';
}

/**
 * Keyframes for a set of nodes (what a glTF animation loads as). Play it with an `AnimationMixer`.
 * @experimental
 */
export class AnimationClip {
  readonly duration: number;
  constructor(public name: string, public tracks: AnimationTrack[]) {
    this.duration = tracks.reduce((d, t) => Math.max(d, t.times.length ? t.times[t.times.length - 1] : 0), 0);
  }
}

/** One playing clip. Change `weight` to cross-fade, `speed` to slow down or reverse, `time` to scrub. */
export class AnimationAction {
  time = 0;
  speed = 1;
  weight = 1;
  loop = true;
  playing = true;
  constructor(readonly clip: AnimationClip) {}
}

function sampleTrack(t: AnimationTrack, time: number, out: number[]): void {
  const n = t.times.length, stride = t.path === 'weights' ? (t.stride ?? 1) : t.path === 'rotation' ? 4 : 3;
  if (n === 0) return;
  let i = 0;
  if (time >= t.times[n - 1]) i = n - 1;
  else if (time > t.times[0]) { while (i < n - 2 && time >= t.times[i + 1]) i++; }
  const get = (k: number, c: number) => t.values[k * stride + c];
  if (n === 1 || time <= t.times[0] || i === n - 1 || t.interpolation === 'STEP') { for (let c = 0; c < stride; c++) out[c] = get(i, c); return; }
  const f = (time - t.times[i]) / Math.max(1e-9, t.times[i + 1] - t.times[i]);
  if (t.path === 'rotation') {
    let ax = get(i, 0), ay = get(i, 1), az = get(i, 2), aw = get(i, 3);
    let bx = get(i + 1, 0), by = get(i + 1, 1), bz = get(i + 1, 2), bw = get(i + 1, 3);
    let d = ax * bx + ay * by + az * bz + aw * bw;
    if (d < 0) { bx = -bx; by = -by; bz = -bz; bw = -bw; d = -d; }
    let s0 = 1 - f, s1 = f;
    if (d < 0.9995) { const th = Math.acos(d), sn = Math.sin(th); s0 = Math.sin((1 - f) * th) / sn; s1 = Math.sin(f * th) / sn; }
    const x = s0 * ax + s1 * bx, y = s0 * ay + s1 * by, z = s0 * az + s1 * bz, w = s0 * aw + s1 * bw, l = Math.hypot(x, y, z, w) || 1;
    out[0] = x / l; out[1] = y / l; out[2] = z / l; out[3] = w / l;
  } else for (let c = 0; c < 3; c++) out[c] = get(i, c) * (1 - f) + get(i + 1, c) * f;
}

/**
 * Plays animation clips on the nodes they target: `const mixer = new AnimationMixer(); mixer.play(clip); engine.mixers.push(mixer)`
 * (the engine then calls `update(dt)` every frame), or call `mixer.update(dt)` yourself. Several actions blend by `weight`.
 * @experimental
 */
export class AnimationMixer {
  readonly actions: AnimationAction[] = [];
  /** Start a clip and return its action (reuse it to stop, fade or scrub). */
  play(clip: AnimationClip, opts: { loop?: boolean; speed?: number; weight?: number } = {}): AnimationAction {
    const a = new AnimationAction(clip);
    a.loop = opts.loop ?? true; a.speed = opts.speed ?? 1; a.weight = opts.weight ?? 1;
    this.actions.push(a);
    return a;
  }
  stop(action: AnimationAction): void { const i = this.actions.indexOf(action); if (i >= 0) this.actions.splice(i, 1); }
  /** Advance every playing action by `dt` seconds and write the blended result into the animated nodes. */
  update(dt: number): void {
    type Acc = { v: number[]; w: number };
    const acc = new Map<Object3D, Partial<Record<AnimationTrack['path'], Acc>>>();
    const tmp = [0, 0, 0, 0];
    for (const a of this.actions) {
      if (!a.playing) continue;
      a.time += dt * a.speed;
      const d = a.clip.duration;
      if (d > 0) {
        if (a.loop) a.time = ((a.time % d) + d) % d;
        else if (a.time >= d) { a.time = d; a.playing = false; }
        else if (a.time < 0) { a.time = 0; a.playing = false; }
      }
      if (a.weight <= 0) continue;
      for (const t of a.clip.tracks) {
        sampleTrack(t, a.time, tmp);
        const n = t.path === 'weights' ? (t.stride ?? 1) : t.path === 'rotation' ? 4 : 3;
        let per = acc.get(t.target);
        if (!per) { per = {}; acc.set(t.target, per); }
        let e = per[t.path];
        if (!e) { e = { v: new Array(n).fill(0), w: 0 }; per[t.path] = e; }
        // rotations: sign-aligned weighted sum (a normalised blend); translations / scales: weighted average
        let sgn = 1;
        if (n === 4 && e.w > 0) sgn = (e.v[0] * tmp[0] + e.v[1] * tmp[1] + e.v[2] * tmp[2] + e.v[3] * tmp[3]) < 0 ? -1 : 1;
        for (let c = 0; c < n; c++) e.v[c] += tmp[c] * a.weight * sgn;
        e.w += a.weight;
      }
    }
    for (const [target, per] of acc) {
      if (per.translation) { const e = per.translation; target.position = [e.v[0] / e.w, e.v[1] / e.w, e.v[2] / e.w]; }
      if (per.scale) { const e = per.scale; target.scale = [e.v[0] / e.w, e.v[1] / e.w, e.v[2] / e.w]; }
      if (per.weights) {                                   // morph weights go to every mesh under the node (a glTF mesh with several primitives)
        const e = per.weights;
        const apply = (m: Mesh) => { for (let i = 0; i < m.morphWeights.length; i++) m.morphWeights[i] = (e.v[i] ?? 0) / e.w; };
        if (target instanceof Mesh) apply(target);
        for (const c of target.children) if (c instanceof Mesh) apply(c);
      }
      if (per.rotation) { const e = per.rotation, l = Math.hypot(e.v[0], e.v[1], e.v[2], e.v[3]) || 1; target.quaternion = [e.v[0] / l, e.v[1] / l, e.v[2] / l, e.v[3] / l] as Q4; }
    }
  }
}
