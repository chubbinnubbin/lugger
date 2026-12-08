import { defineConfig } from 'vite';

// The built page goes straight into the Go binary (internal/web/dist, embedded).
export default defineConfig({
  build: {
    outDir: '../internal/web/dist',
    emptyOutDir: true,
    target: ['chrome111', 'edge111', 'firefox115', 'safari16.4'],
    chunkSizeWarningLimit: 6000,
    assetsInlineLimit: 0, // keep fonts and wasm as files: CSP has no data: fonts
    modulePreload: { polyfill: false }, // the polyfill is an inline script, which CSP forbids
    // VS Code's language-detection bundle loads its TensorFlow CPU backend with require('./979.js').
    commonjsOptions: { dynamicRequireTargets: ['node_modules/@vscode/vscode-languagedetection/dist/lib/979.js'] },
  },
  worker: { format: 'es' },
  server: { proxy: { '/api': 'http://127.0.0.1:8080', '/readyz': 'http://127.0.0.1:8080' } },
});
