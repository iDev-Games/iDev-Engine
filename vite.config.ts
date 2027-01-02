import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// Site + examples build (npm run build). The static website lives in public/ and is copied as-is to dist/;
// the WebGPU pages below are bundled by Vite. The npm library has its own config: vite.lib.config.ts.
export default defineConfig({
  // the live preview session (tools/live.mjs) decides itself when to rebuild: Vite's own full-page reload on every edit would race it
  server: process.env.IDEV_NO_HMR ? { hmr: false } : undefined,
  // Dev server: `/` is the website's home page (public/index.html), `/app.html` the demo runner, `/examples.html` the gallery.
  plugins: [{
    // Live preview only (IDEV_NO_HMR, tools/live.mjs): a module imported as 'x.ts?v=N' gets ALL its relative imports as '?v=N' too, so importing a
    // model module with a fresh N re-evaluates the whole chain under it (the helpers it uses), and an edit to a helper shows without a page reload.
    name: 'idev-fresh-chain',
    apply: 'serve',
    enforce: 'pre',
    async resolveId(source, importer, opts) {
      if (!process.env.IDEV_NO_HMR || !importer || !source.startsWith('.')) return null;
      const m = /[?&]v=(\d+)/.exec(importer);
      if (!m) return null;
      const r = await this.resolve(source, importer.replace(/\?.*$/, ''), { ...opts, skipSelf: true });
      if (!r || r.external || r.id.includes('node_modules')) return null;
      return r.id.replace(/\?.*$/, '') + '?v=' + m[1];
    },
  }, {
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
        world: resolve(__dirname, 'examples/world.html'),
        dam: resolve(__dirname, 'examples/dam.html'),
        sculpt: resolve(__dirname, 'examples/sculpt.html'),
        materials: resolve(__dirname, 'examples/materials.html'),
        houses: resolve(__dirname, 'examples/houses.html'),
        physics: resolve(__dirname, 'examples/physics.html'),
        snake: resolve(__dirname, 'examples/snake.html'),
        rovers: resolve(__dirname, 'examples/rovers.html'),
        camera: resolve(__dirname, 'examples/camera.html'),
        cloth: resolve(__dirname, 'examples/cloth.html'),
        net: resolve(__dirname, 'examples/net.html'),
        quickstart: resolve(__dirname, 'examples/quickstart.html'),
      },
    },
  },
});
