// Builds sculpted people off the main thread (the medium model takes ~1 s and the high one several seconds): the world demo posts { id, opts } and gets { id, model } back.
import { sculptPerson } from '../src/index';
import type { SculptPersonOptions } from '../src/index';

self.onmessage = (e: MessageEvent<{ id: number; opts: SculptPersonOptions }>) => {
  (self as unknown as Worker).postMessage({ id: e.data.id, model: sculptPerson(e.data.opts) });
};
