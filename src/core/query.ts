/**
 * Optional URL tuning knobs (?ts=, ?sub=, ?iter=, ?bk=, ?fr=, ... see docs/AI_GUIDE.md). They are OFF for library users so an app's own
 * query parameters can never change the engine, and so importing the package works in Node / SSR. The demo pages (app.html) opt in
 * with <script>window.__IDEV_URL_PARAMS__ = true</script> before the module script.
 */
export const urlParams: URLSearchParams =
  (globalThis as { __IDEV_URL_PARAMS__?: boolean }).__IDEV_URL_PARAMS__ === true && typeof location !== 'undefined'
    ? new URLSearchParams(location.search)
    : new URLSearchParams();
