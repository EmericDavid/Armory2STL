import { defineConfig } from 'electron-vite';

// Entries follow electron-vite's defaults: src/main/index.ts,
// src/preload/index.ts and src/renderer/index.html.
export default defineConfig({
  main: {},
  preload: {
    build: {
      // A sandboxed preload must be CommonJS.
      rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } },
    },
  },
  renderer: {},
});
