/**
 * TEST MODE (`engine.autoplay`): play the game without a human, in fixed steps, with a bot, a record of its state, and a stop at the first thing that goes wrong. Screenshots
 * show one moment; this finds the crash loop, the NaN and the player who fell out of the world.
 */
export interface AutoplayOptions {
  /** How long to play in game seconds (default 10). */
  seconds?: number;
  /** Fixed step (default 1/60). */
  dt?: number;
  /** Seeds `engine.random()` first, so a run can be replayed. */
  seed?: number;
  /** Your player: called before every step. Press buttons with `engine.input.hold('jump', true)` / `engine.input.setAxis('move.y', 1)`. */
  bot?: (time: number, step: number) => void;
  /** The state worth recording: any plain object. Every number in it is also checked for NaN / Infinity. */
  probe?: () => Record<string, unknown>;
  /** Record the probe every this many steps (default 30). */
  every?: number;
  /** Checked every step: return a message (or false) when something is wrong, e.g. `() => player.y > -10 || 'fell out of the world'`. */
  check?: () => boolean | string | void;
  /** End the run successfully when this returns true. */
  until?: () => boolean;
  /** Draw every this many steps (default 10; 0 = only at the end). Drawing is most of the time a step takes. */
  render?: number;
}

export interface AutoplayResult {
  ok: boolean;
  /** Steps actually run, and the game time they cover. */
  steps: number;
  time: number;
  /** Why it stopped early: an exception, a failed `check`, a NaN in the probe, a GPU error. */
  failure: { step: number; time: number; reason: string } | null;
  trace: { step: number; time: number; state: Record<string, unknown> }[];
}

/** What the runner needs from the engine. */
export interface AutoplayHost {
  step(dt: number, render: boolean): void;
  /** Let read-backs and timers run; `gpu` = also wait until the GPU has finished what was submitted. */
  wait(gpu: boolean): Promise<void>;
  seed(n: number): void;
  errors(): string[];
  releaseInput(): void;
}

function badNumber(v: unknown, path: string, depth: number): string | null {
  if (typeof v === 'number') return Number.isFinite(v) ? null : `${path} is ${v}`;
  if (!v || typeof v !== 'object' || depth > 4) return null;
  for (const [k, x] of Object.entries(v)) { const r = badNumber(x, path ? `${path}.${k}` : k, depth + 1); if (r) return r; }
  return null;
}

export async function autoplay(host: AutoplayHost, o: AutoplayOptions = {}): Promise<AutoplayResult> {
  const dt = o.dt ?? 1 / 60, total = Math.max(1, Math.round((o.seconds ?? 10) / dt)), every = Math.max(1, o.every ?? 30), draw = o.render ?? 10;
  if (o.seed !== undefined) host.seed(o.seed);
  const trace: AutoplayResult['trace'] = [];
  let failure: AutoplayResult['failure'] = null, step = 0;
  const errorsBefore = host.errors().length;
  const fail = (reason: string) => { failure ??= { step, time: +(step * dt).toFixed(3), reason }; };
  const record = () => {
    if (!o.probe) return;
    const state = o.probe();
    const bad = badNumber(state, '', 0);
    trace.push({ step, time: +(step * dt).toFixed(3), state: JSON.parse(JSON.stringify(state)) });
    if (bad) fail('not a finite number: ' + bad);
  };
  try {
    record();
    while (step < total && !failure) {
      o.bot?.(step * dt, step);
      step++;
      const drawn = step === total || (draw > 0 && step % draw === 0);
      host.step(dt, drawn);
      await host.wait(drawn || step % 10 === 0);   // read-backs and timers get their turn every step; the GPU is caught up every few, so work does not pile up
      if (o.probe) { const bad = badNumber(o.probe(), '', 0); if (bad) fail('not a finite number: ' + bad); }
      const c = o.check?.();
      if (c === false) fail('check failed'); else if (typeof c === 'string') fail(c);
      const e = host.errors();
      if (e.length > errorsBefore) fail('GPU error: ' + e[errorsBefore]);
      if (step % every === 0 || failure) record();
      if (o.until?.()) break;
    }
    if (!failure && step % every !== 0) record();
  } catch (e) {
    fail('exception: ' + (e instanceof Error ? `${e.message}\n${(e.stack ?? '').split('\n').slice(1, 4).join('\n')}` : String(e)));
  } finally {
    host.releaseInput();
  }
  return { ok: !failure, steps: step, time: +(step * dt).toFixed(3), failure, trace };
}
