import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// Site + examples build (npm run build). The static website lives in public/ and is copied as-is to dist/;
// the WebGPU pages below are bundled by Vite. The npm library has its own config: vite.lib.config.ts.
export default defineConfig({
  // Relative asset URLs ('./assets/...') so the build works from any folder or sub-path
  // (GitHub Pages, itch.io, a CDN folder, ...), not just a domain root.
  base: './',
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        app: resolve(__dirname, 'app.html'),                         // demo runner: ?demo=battle|models|army|forest|ragdoll|inspect, ?mat=...
        crowd: resolve(__dirname, 'examples/crowd.html'),
        ragdoll: resolve(__dirname, 'examples/ragdoll.html'),
        tower: resolve(__dirname, 'examples/tower.html'),
      },
    },
  },
});
