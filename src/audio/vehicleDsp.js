/**
 * A CAR'S VOICE, sample by sample: a turbocharged engine with anti-lag, straight-cut gears, gravel under the tyres, things rushing past, wind and impacts.
 * Written for the rally game UNFINISHED (iDev.Games) and moved into the engine. Plain JavaScript with no imports ON PURPOSE: `vehicle.ts` also sends this
 * file's text to an AudioWorklet, so it must stay self-contained (and Node can use the class as it is).
 */

/** State variable filter: f = 2 sin(pi fc / sr), q = damping. Returns the band-pass output. */
class Band {
  constructor() { this.a = 0; this.b = 0; }
  run(x, f, q) { this.b += f * this.a; this.a += f * (x - this.b - q * this.a); return this.a; }
}

export class CarVoice {
  constructor(sr, opt = {}) {
    this.sr = sr;
    this.p = { on: 1, rpm: 1500, load: 0, boost: 0, cut: 0, speed: 0, slip: 0, loose: 0, wet: 0, ground: 1, whine: 0, inside: 0, treeL: 0, treeR: 0 };
    this.s = { ...this.p };
    // where in the two-revolution cycle each cylinder fires, and how strong it is: a little uneven is what makes it an engine and not a buzzer
    const n = Math.max(1, Math.min(12, Math.round(opt.cylinders || 4))), uneven = opt.uneven ?? 1;
    const AMP = [1, 0.9, 1.05, 0.94], OFF = [0, 0.006, -0.004, 0.003];
    this.n = n;
    this.amp = []; this.off = []; this.jit = [];
    for (let c = 0; c < n; c++) { this.amp.push(1 + (AMP[c % 4] - 1) * uneven); this.off.push((c / n + OFF[c % 4] * uneven + 1) % 1); this.jit.push(1); }
    this.norm = 4 / n;                                     // more cylinders overlap more: keep the level
    this.pipe1 = opt.pipes?.[0] ?? 0.0041; this.pipe2 = opt.pipes?.[1] ?? 0.0067;
    this.turbo = opt.turbo ?? 1; this.gears = opt.gears ?? 1;
    this.cyc = 0;
    this.d1 = new Float32Array(4096); this.d2 = new Float32Array(4096); this.i = 0; this.lp = 0; this.lp2 = 0;
    for (const k of ['boom', 'mid', 'rasp', 'gr', 'gl', 'hiss', 'wind', 'water', 'flutB', 'intake', 'popB', 'hitB', 'passL', 'passR']) this[k] = new Band();
    this.dcx = 0; this.dcy = 0; this.tw = 0; this.wh = 0; this.pop = 0; this.flut = 0; this.flutT = 0; this.hit = 0; this.hitT = 0; this.wetHit = 0; this.master = 0; this.prevLoad = 0; this.seed = 12345;
  }
  /** Noise, -1..1. */
  rnd() { this.seed = (Math.imul(this.seed, 1664525) + 1013904223) | 0; return this.seed / 2147483648; }

  event(k, v) {
    if (k === 'pop') this.pop = Math.max(this.pop, 0.35 + 0.65 * v);
    else if (k === 'hit') { this.hit = Math.max(this.hit, Math.min(1, v)); this.hitT = 0; }
    else if (k === 'splash') this.wetHit = Math.max(this.wetHit, v);
  }

  process(L, R, n) {
    const s = this.s, p = this.p, sr = this.sr, F = (f) => 2 * Math.sin((Math.PI * Math.min(f, sr / 7)) / sr), TAU = 6.283185;
    const e = 1 - Math.exp(-n / sr / 0.025); for (const k in p) s[k] += (p[k] - s[k]) * e;
    if (this.prevLoad > 0.6 && p.load < 0.2 && s.boost > 0.55 && this.turbo > 0) { this.flut = s.boost; this.flutT = 0; this.prevLoad = 0; }
    this.prevLoad = Math.max(p.load, this.prevLoad * 0.995);
    const load = s.load, rpm = Math.max(500, s.rpm), D1 = Math.round(sr * this.pipe1), D2 = Math.round(sr * this.pipe2), inside = s.inside > 0.5, cyls = this.n;
    const kl = 1 - Math.exp((-TAU * (380 + load * 3300 + rpm * 0.22 + (inside ? -250 : 0))) / sr), step = rpm / 120 / sr;
    const fb = F(118), fm = F(430 + rpm * 0.02), fr = F(1500 + rpm * 0.1), fi = F(900 + rpm * 0.25), fire0 = (0.34 + 0.66 * load) * this.norm;
    const v = Math.abs(s.speed), roll = Math.min(1, v / 32) * s.ground, slip = Math.min(1, s.slip / 14) * s.ground;
    const fg = F(170 + v * 9), fgl = F(620 + v * 22 + slip * 500), fh = F(3600), fw = F(260 + v * 9), fwa = F(1300), fp = F(620), fhit = F(950);
    const fpass = F(420 + v * 16), pass = 0.55 * Math.min(1, v / 30) ** 1.5 * (inside ? 0.55 : 1), gA = 0.1 * roll + 0.1 * slip, glA = (0.05 * roll * (0.4 + s.loose) + 0.17 * slip) * (1 - 0.45 * s.wet);
    for (let i = 0; i < n; i++) {
      this.master += ((p.on ? 1 : 0) - this.master) * (4 / sr);
      // combustion: one uneven pulse per cylinder per two revolutions, each with a breath of turbulence
      this.cyc += step; if (this.cyc >= 1) this.cyc -= 1;
      let x = 0, gate = 0; const nz = this.rnd();
      for (let c = 0; c < cyls; c++) {
        let f = this.cyc - this.off[c]; if (f < 0) f += 1; f *= cyls;
        if (f < step * cyls) this.jit[c] = 1 + this.rnd() * (0.07 + 0.12 * (1 - load));
        if (f < 1) { const u = f < 0.16 ? f / 0.16 : Math.exp(-(f - 0.16) * 5.2), a = this.amp[c] * this.jit[c]; x += a * u; gate += a * u * u; }
      }
      const fire = (1 - s.cut) * fire0; x = (x - 0.33) * fire + nz * gate * (0.1 + 0.22 * load) * fire;
      // exhaust: two pipes of different length, then the silencer that hardly is one
      const j = this.i & 4095, y1 = x - 0.52 * this.d1[(this.i - D1) & 4095], y2 = x + 0.4 * this.d2[(this.i - D2) & 4095]; this.d1[j] = y1 * 0.92; this.d2[j] = y2 * 0.9; this.i = (this.i + 1) & 0xffffff;
      let y = 0.6 * y1 + 0.5 * y2; this.lp += (y - this.lp) * kl; this.lp2 += (this.lp - this.lp2) * kl;
      y = this.lp2 * 0.9 + this.boom.run(y, fb, 0.5) * 0.45 + this.mid.run(y, fm, 0.7) * 0.42 * (0.4 + load) + this.rasp.run(y, fr, 0.9) * 0.3 * load;
      y = Math.tanh(y * (1.1 + 1.5 * load)) * (0.42 + 0.3 * load);
      // turbo whistle, intake roar, blow-off chatter, anti-lag bangs
      this.tw += (3600 + 5400 * s.boost + rpm * 0.12) / sr; if (this.tw > 1) this.tw -= 1;
      y += (Math.sin(this.tw * TAU) * 0.013 * s.boost * s.boost + this.intake.run(nz, fi, 0.8) * 0.055 * s.boost * load) * this.turbo;
      if (this.flut > 0.01) { this.flutT += 1 / sr; y += this.flutB.run(this.rnd(), fi, 0.6) * Math.max(0, Math.sin(this.flutT * TAU * (27 - this.flutT * 18))) * this.flut * 0.2 * this.turbo; this.flut *= 1 - 5.2 / sr; }
      let snd = 0;
      if (this.pop > 0.004) { snd += Math.tanh(this.popB.run(this.rnd(), fp, 0.55) * 3.2 * this.pop) * 0.75 * this.pop; this.pop *= 1 - 34 / sr; }
      // straight-cut gears
      this.wh += s.whine / sr; if (this.wh > 10000) this.wh -= 10000;
      y += (Math.sin(this.wh * TAU) + 0.5 * Math.sin(this.wh * TAU * 2 + 1) + 0.25 * Math.sin(this.wh * TAU * 1.5)) * Math.min(1, s.whine / 1500) * (0.4 + 0.6 * load) * (inside ? 0.036 : 0.017) * this.gears;
      // ground: rumble, crushed gravel, spray, air, and the rush of every tree that goes by, on its own side
      const w = this.rnd(), rough = this.gr.run(w, fg, 0.9) * gA * 1.5 + this.gl.run(w, fgl, 1.1) * glA * 1.7 + this.hiss.run(w, fh, 1.2) * (0.05 * slip + 0.018 * roll) * (1 + s.wet), air = this.wind.run(this.rnd(), fw, 1.2) * 0.12 * Math.min(1, (v * v) / 1700);
      const pl = this.passL.run(this.rnd(), fpass, 1.1) * s.treeL * pass, pr = this.passR.run(this.rnd(), fpass, 1.1) * s.treeR * pass;
      if (this.wetHit > 0.004) { snd += this.water.run(this.rnd(), fwa, 0.9) * this.wetHit * 0.5; this.wetHit *= 1 - 4 / sr; }
      if (this.hit > 0.003) {
        this.hitT += 1 / sr; const t = this.hitT;
        snd += (Math.sin(TAU * (74 * t - 40 * t * t)) * Math.exp(-t * 11) * 0.9 + this.hitB.run(this.rnd(), fhit, 0.5) * Math.exp(-t * 15) * 0.8 + (Math.sin(t * 2600) + Math.sin(t * 4130) + Math.sin(t * 6970)) * Math.exp(-t * 26) * 0.12) * this.hit; if (t > 0.6) this.hit = 0;
      }
      const c = y * (inside ? 0.86 : 1) + rough + air + snd; this.dcy = c - this.dcx + 0.9985 * this.dcy; this.dcx = c;
      L[i] = Math.tanh((this.dcy + pl + pr * 0.25) * 0.95) * this.master; R[i] = Math.tanh((this.dcy + pr + pl * 0.25) * 0.95) * this.master;
    }
  }
}
