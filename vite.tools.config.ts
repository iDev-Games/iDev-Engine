import { defineConfig } from 'vite';
import { resolve } from 'node:path';

// The pages the shipped `idev-engine` command drives (inspector, sound lab), prebuilt so a project that only installed the package can use them:
// dist-tools/app.html (?demo=inspect) and dist-tools/tools/sound.html. `npm run build:tools`; they ship in the package.
export default defineConfig({
  publicDir: false,
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist-tools',
    emptyOutDir: true,
    chunkSizeWarningLimit: 4000,
    rollupOptions: { input: { app: resolve(__dirname, 'app.html'), sound: resolve(__dirname, 'tools/sound.html') } },
  },
});
