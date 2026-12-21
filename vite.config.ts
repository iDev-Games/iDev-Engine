import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// Site + examples build (npm run build). The static website lives in public/ and is copied as-is to dist/;
// the WebGPU pages below are bundled by Vite. The npm library has its own config: vite.lib.config.ts.
export default defineConfig({
  // Dev server: `/` is the website's home page (public/index.html), `/app.html` the demo runner, `/examples.html` the gallery.
  plugins: [{
    name: 'site-home',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url === '/' || req.url?.startsWith('/?')) req.url = '/index.html' + (req.url.length > 1 ? req.url.slice(1) : '');
        next();
      });
    },
  }],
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
        scene: resolve(__dirname, 'examples/scene.html'),
        terrain: resolve(__dirname, 'examples/terrain.html'),
        vehicle: resolve(__dirname, 'examples/vehicle.html'),
        dam: resolve(__dirname, 'examples/dam.html'),
        physics: resolve(__dirname, 'examples/physics.html'),
      },
    },
  },
});
