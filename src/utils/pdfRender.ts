export interface LoadedPdfSession {
  numPages: number;
  fileName: string;
  renderPageToCanvas: (pageNumber: number, targetWidth?: number) => Promise<HTMLCanvasElement>;
  destroy: () => void;
}

let workerInitialized = false;

async function loadPdfJs() {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  if (!workerInitialized) {
    try {
      const workerMod = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
      pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
      workerInitialized = true;
    } catch {
      // Fallback: pdfjs will attempt fake worker if worker URL fails
      workerInitialized = true;
    }
  }
  return pdfjs;
}

/**
 * Loads a PDF file client-side for on-demand page rendering inside the live meeting whiteboard.
 * Renders only one page at a time to keep memory usage low on phones and tablets.
 */
export async function openPdfForWhiteboard(file: File): Promise<LoadedPdfSession> {
  const pdfjs = await loadPdfJs();
  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjs.getDocument({data});
  const pdfDoc = await loadingTask.promise;

  const pageCache = new Map<number, HTMLCanvasElement>();

  const renderPageToCanvas = async (
    pageNumber: number,
    targetWidth = 1280,
  ): Promise<HTMLCanvasElement> => {
    const safePage = Math.max(1, Math.min(pdfDoc.numPages, Math.floor(pageNumber)));
    const cached = pageCache.get(safePage);
    if (cached) return cached;

    const page = await pdfDoc.getPage(safePage);
    const baseViewport = page.getViewport({scale: 1});
    const scale = Math.max(0.5, Math.min(2.5, targetWidth / Math.max(1, baseViewport.width)));
    const viewport = page.getViewport({scale});

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('تعذر تجهيز صفحة الـ PDF للعرض.');
    }

    // White background so transparent PDF pages look crisp
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({canvasContext: ctx, canvas, viewport}).promise;

    // Keep at most 6 rendered pages cached to protect phone RAM
    if (pageCache.size >= 6) {
      const oldestKey = pageCache.keys().next().value;
      if (oldestKey !== undefined) pageCache.delete(oldestKey);
    }
    pageCache.set(safePage, canvas);
    return canvas;
  };

  return {
    numPages: pdfDoc.numPages,
    fileName: file.name,
    renderPageToCanvas,
    destroy: () => {
      pageCache.clear();
      try {
        void loadingTask.destroy().catch(() => {});
      } catch {
        // ignore cleanup errors
      }
    },
  };
}
