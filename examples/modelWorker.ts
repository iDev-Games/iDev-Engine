// Builds models off the main thread while the world demo loads the rest (a first-person arm meshes a distance field in about 5 s, the Defender bakes its ambient occlusion in about 3 s: on the main
// thread each froze the tab). It posts { kind, opts } and gets { model } back. Models are plain data, so they cross the thread boundary and `meshesFromModel` makes the meshes at home.
import { fpsArm } from '../src/index';
import { lowPolyDefender } from '../src/advanced';

self.onmessage = (e: MessageEvent<{ kind: 'arm' | 'defender'; opts: never }>) => {
  const { kind, opts } = e.data;
  (self as unknown as Worker).postMessage({ model: kind === 'arm' ? fpsArm(opts) : lowPolyDefender(opts) });
};
