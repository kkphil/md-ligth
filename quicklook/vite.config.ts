import { defineConfig } from 'vite'

// URLs escape spaces and umlauts, file paths don't.
const local = (path: string) => decodeURIComponent(new URL(path, import.meta.url).pathname)

// Builds quicklook/render.ts into one self-contained script for JavaScriptCore.
export default defineConfig({
  // The "worker" condition picks DOM-free builds of dependencies.
  resolve: { conditions: ['worker', 'module', 'import', 'default'] },
  define: { 'process.env.NODE_ENV': '"production"' },
  publicDir: false,
  build: {
    lib: {
      entry: local('./render.ts'),
      formats: ['iife'],
      name: 'MDLRender',
      fileName: () => 'render.js',
    },
    outDir: local('./build/resources'),
    emptyOutDir: true,
    target: 'safari15',
    cssCodeSplit: false,
    reportCompressedSize: false,
  },
})
