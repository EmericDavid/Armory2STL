import { defineConfig } from 'electron-vite';

// Entries follow electron-vite's defaults: src/main/index.ts,
// src/preload/index.ts and src/renderer/index.html.
export default defineConfig({
  main: {
    build: {
      // The packager omits dependency examples, including Three's marching cubes table.
      externalizeDeps: { exclude: ['three'] },
    },
  },
  preload: {
    build: {
      // A sandboxed preload must be CommonJS.
      rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } },
    },
  },
  renderer: {},
});
