import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// npm library build: dist-lib/idev-engine.js (ES module, no runtime dependencies; WGSL shaders are inlined as strings).
// Type declarations are emitted by `tsc -p tsconfig.lib.json` (see the build:lib script).
export default defineConfig({
  publicDir: false,
  build: {
    target: 'es2022',
    outDir: 'dist-lib',
    emptyOutDir: true,
    sourcemap: true,
    minify: false,   // readable stack traces for people (and AIs) debugging inside the package
    lib: { entry: resolve(__dirname, 'src/index.ts'), formats: ['es'], fileName: () => 'idev-engine.js' },
  },
});
