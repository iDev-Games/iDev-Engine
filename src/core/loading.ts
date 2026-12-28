/**
 * Hide the page's loading splash: an element with id `idev-loading` (the examples show the iDev face there while WebGPU starts and
 * the shaders compile). The engine calls this after its first frame; call it yourself if you draw the first frame some other way.
 * Safe in Node (does nothing).
 */
export function hideLoading(): void {
  if (typeof document === 'undefined') return;
  const el = document.getElementById('idev-loading');
  if (!el) return;
  el.classList.add('done');
  setTimeout(() => el.remove(), 700);
}

/** What `loadStep` measured: each stage's name and how long the main thread was busy with it (ms) before the next call. */
export const loadLog: { text: string; ms: number; at?: number }[] = [];
/** Stretches (ms) where the main thread was busy for more than 50 ms without yielding, seen while loading (the browser's long-task report; Chromium only). The longest is what the user feels as a frozen tab. */
export const loadLongTasks: number[] = [];
let lastStep = 0, lastText = '', watching = false;

/**
 * A LOADING STAGE: call it between the heavy parts of a long start (`await loadStep('Growing the forest', 0.4)`). It shows the stage name and a progress bar (0..1, a thin bar under the splash's
 * text; the splash is the element `idev-loading`) and then GIVES THE BROWSER A FRAME, so the page repaints and answers the mouse. A start that runs seconds of JavaScript in one block makes the
 * browser ask "Page unresponsive: Wait or Exit"; a start cut into stages of a few hundred milliseconds does not. The time each stage kept the thread busy is in `loadLog` (find the long ones
 * and split them). Safe in Node (it only yields). `loadStep('Ready', 1)` at the end; `hideLoading()` then removes the splash.
 */
export async function loadStep(text: string, fraction?: number): Promise<void> {
  if (!watching && typeof PerformanceObserver !== 'undefined') { watching = true; try { new PerformanceObserver((l) => { for (const e of l.getEntries()) loadLongTasks.push(Math.round(e.duration)); }).observe({ type: 'longtask', buffered: true }); } catch { /* not supported */ } }
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (lastStep) loadLog.push({ text: lastText, ms: Math.round(now - lastStep), at: Math.round(lastStep) });
  if (typeof document !== 'undefined') {
    const el = document.getElementById('idev-loading');
    if (el) {
      const label = el.querySelector('.s');
      if (label) label.textContent = text;
      let bar = el.querySelector<HTMLElement>('.idev-bar');
      if (!bar) {
        const track = document.createElement('div');
        track.style.cssText = 'width:min(320px,70vw);height:3px;border-radius:2px;background:rgba(255,255,255,.12);overflow:hidden;margin-top:4px';
        bar = document.createElement('div'); bar.className = 'idev-bar';
        bar.style.cssText = 'height:100%;width:0;background:#ffd66b;transition:width .25s ease-out';
        track.appendChild(bar); el.appendChild(track);
      }
      if (fraction !== undefined) bar.style.width = Math.round(Math.min(1, Math.max(0, fraction)) * 100) + '%';
    }
  }
  // give the browser a frame to paint it (a hidden tab never runs animation frames: do not wait for one for more than a moment)
  await new Promise<void>((res) => {
    let done = false; const go = () => { if (!done) { done = true; res(); } };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(go, 0));
    setTimeout(go, 60);
  });
  lastText = text; lastStep = typeof performance !== 'undefined' ? performance.now() : Date.now();
}
