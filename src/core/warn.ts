const seen = new Set<string>();

/** Say something once per page: for combinations that run without an error but do not look or behave as expected. */
export function warnOnce(key: string, message: string): void {
  if (seen.has(key)) return;
  seen.add(key);
  console.warn('idev-engine: ' + message);
}
