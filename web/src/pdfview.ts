// PDF previews with PDF.js, loaded only when a PDF is opened. Pages draw as you scroll, with a
// text layer so text can be selected, copied and found. The file is already decrypted in memory;
// PDF.js reads it from there (nothing is fetched but PDF.js's own files from this server).
import 'pdfjs-dist/web/pdf_viewer.css';
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

export interface PdfView {
  el: HTMLElement;
  pages: number;
  zoom(step: 1 | -1 | 0): void;
  find(q: string, again?: boolean, back?: boolean): void;
  destroy(): void;
}

// Files PDF.js reads on demand (copied into the build under /pdfjs/ by vite.config.ts).
const ASSETS = '/pdfjs/';

export async function openPdf(data: Uint8Array, signal: AbortSignal): Promise<PdfView> {
  const lib = await import('pdfjs-dist');
  (globalThis as any).pdfjsLib = lib; // the viewer module reads it from here
  const viewerLib = await import('pdfjs-dist/web/pdf_viewer.mjs');
  lib.GlobalWorkerOptions.workerSrc = workerSrc;

  const task = lib.getDocument({
    data,
    wasmUrl: `${ASSETS}wasm/`,
    standardFontDataUrl: `${ASSETS}standard_fonts/`,
    cMapUrl: `${ASSETS}cmaps/`,
    iccUrl: `${ASSETS}iccs/`,
    enableXfa: false,
    isEvalSupported: false, // no eval: the page's CSP forbids it anyway
  } as any);
  signal.addEventListener('abort', () => task.destroy());
  const doc = await task.promise;

  const viewer = document.createElement('div');
  viewer.className = 'pdfViewer';
  const container = document.createElement('div');
  container.className = 'pdf-container';
  container.tabIndex = 0;
  container.append(viewer);

  const eventBus = new viewerLib.EventBus();
  const linkService = new viewerLib.PDFLinkService({ eventBus, externalLinkTarget: viewerLib.LinkTarget.BLANK, externalLinkRel: 'noopener noreferrer nofollow' });
  const findController = new viewerLib.PDFFindController({ eventBus, linkService });
  const pdfViewer = new viewerLib.PDFViewer({ container, viewer, eventBus, linkService, findController, removePageBorders: false, annotationMode: lib.AnnotationMode.ENABLE });
  linkService.setViewer(pdfViewer);
  eventBus.on('pagesinit', () => { pdfViewer.currentScaleValue = 'page-width'; });
  pdfViewer.setDocument(doc);
  linkService.setDocument(doc, null);

  const fit = () => { if (['page-width', 'page-fit', 'auto'].includes(pdfViewer.currentScaleValue)) pdfViewer.currentScaleValue = pdfViewer.currentScaleValue; };
  const ro = new ResizeObserver(fit);
  ro.observe(container);

  return {
    el: container,
    pages: doc.numPages,
    zoom(step) {
      if (step === 0) pdfViewer.currentScaleValue = 'page-width';
      else pdfViewer.currentScale = Math.min(5, Math.max(0.25, pdfViewer.currentScale * (step > 0 ? 1.2 : 1 / 1.2)));
    },
    find(query, again = false, back = false) {
      eventBus.dispatch('find', { source: null, type: again ? 'again' : '', query, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: back, matchDiacritics: false });
    },
    destroy() {
      ro.disconnect();
      pdfViewer.cleanup?.();
      task.destroy();
    },
  };
}
