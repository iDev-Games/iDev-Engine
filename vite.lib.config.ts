import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// npm library build: dist-lib/idev-engine.js, advanced.js and tools.js (ES modules sharing chunks, no runtime dependencies; WGSL shaders are inlined as strings).
// Type declarations are emitted by `tsc -p tsconfig.lib.json` (see the build:lib script).
export default defineConfig({
  publicDir: false,
  build: {
    target: 'es2022',
    outDir: 'dist-lib',
    emptyOutDir: true,
    sourcemap: true,
    minify: false,   // readable stack traces for people (and AIs) debugging inside the package
    lib: {
      entry: { 'idev-engine': resolve(__dirname, 'src/index.ts'), advanced: resolve(__dirname, 'src/advanced.ts'), tools: resolve(__dirname, 'src/tools.ts') },
      formats: ['es'],
      fileName: (_format, name) => `${name}.js`,
    },
  },
});
