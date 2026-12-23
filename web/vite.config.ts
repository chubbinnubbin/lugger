import { defineConfig, type Plugin } from 'vite';
import { readdirSync, readFileSync } from 'node:fs';

// PDF.js reads its image decoders (wasm), the 14 standard fonts, CJK character maps and colour
// profiles on demand; put them in the build under /pdfjs/ (same origin, so the CSP allows them).
function pdfjsAssets(): Plugin {
  const root = 'node_modules/pdfjs-dist';
  return {
    name: 'pdfjs-assets',
    apply: 'build',
    generateBundle() {
      for (const dir of ['wasm', 'standard_fonts', 'cmaps', 'iccs']) {
        for (const f of readdirSync(`${root}/${dir}`)) {
          if (/\.(js|md)$/.test(f) || f.startsWith('LICENSE')) continue;
          this.emitFile({ type: 'asset', fileName: `pdfjs/${dir}/${f}`, source: readFileSync(`${root}/${dir}/${f}`) });
        }
      }
    },
  };
}

// The built page goes straight into the Go binary (internal/web/dist, embedded).
export default defineConfig({
  plugins: [pdfjsAssets()],
  build: {
    outDir: '../internal/web/dist',
    emptyOutDir: true,
    target: ['chrome111', 'edge111', 'firefox115', 'safari16.4'],
    chunkSizeWarningLimit: 6000,
    // Two pages: the app, and the page a share link opens (served without sign-in at /s/<id>).
    rollupOptions: { input: { main: 'index.html', share: 'share.html' } },
    assetsInlineLimit: 0, // keep fonts and wasm as files: CSP has no data: fonts
    modulePreload: { polyfill: false }, // the polyfill is an inline script, which CSP forbids
    // VS Code's language-detection bundle loads its TensorFlow CPU backend with require('./979.js').
    commonjsOptions: { dynamicRequireTargets: ['node_modules/@vscode/vscode-languagedetection/dist/lib/979.js'] },
  },
  worker: { format: 'es' },
  server: { proxy: { '/api': 'http://127.0.0.1:8080', '/readyz': 'http://127.0.0.1:8080' } },
});
