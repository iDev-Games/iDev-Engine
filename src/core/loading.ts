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
