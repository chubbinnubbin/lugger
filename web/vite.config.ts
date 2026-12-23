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
          // Licences ship next to the files they cover. QuickJS runs a PDF's own scripts, which stay off.
          if (/\.(js|md)$/.test(f) || /quickjs/i.test(f)) continue;
          this.emitFile({ type: 'asset', fileName: `pdfjs/${dir}/${f}`, source: readFileSync(`${root}/${dir}/${f}`) });
        }
      }
    },
  };
}

// The built page goes straight into the Go binary (internal/web/dist, embedded).
// PDF.js's viewer stylesheet also styles its own app (sidebars, dialogs, buttons) with global
// class names Lugger uses too (.sidebar, .dialog, .loading, button). Keep only the page viewer's
// rules and scope them to .pdf-container; :root keeps only its custom properties.
const KEEP = /^(\.pdfViewer|\.textLayer|\.annotationLayer|:is\(\.annotationLayer|\.canvasWrapper|\.spread|\[data-main-rotation)/;
function pdfjsScopedCss(): Plugin {
  return {
    name: 'pdfjs-scoped-css',
    enforce: 'pre',
    transform(code, id) {
      if (!id.split('?')[0].endsWith('pdfjs-dist/web/pdf_viewer.css')) return;
      const css = code.replace(/\/\*[\s\S]*?\*\//g, '');
      const out: string[] = [];
      let depth = 0, start = 0;
      for (let i = 0; i < css.length; i++) {
        if (css[i] === '{') depth++;
        else if (css[i] === '}' && --depth === 0) {
          const block = css.slice(start, i + 1).trim();
          start = i + 1;
          const sel = block.slice(0, block.indexOf('{')).trim();
          if (sel === ':root') out.push(block.replace(/(^|[;{\s])color-scheme\s*:[^;}]*;?/g, '$1'));
          else if (KEEP.test(sel)) out.push(sel.split(',').map((x) => `.pdf-container ${x.trim()}`).join(', ') + block.slice(block.indexOf('{')));
        }
      }
      return { code: out.join('\n'), map: null };
    },
  };
}

export default defineConfig({
  plugins: [pdfjsAssets(), pdfjsScopedCss()],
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
