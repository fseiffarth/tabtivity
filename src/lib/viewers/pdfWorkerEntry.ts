/** pdf.js's worker behind `pdfPolyfills`, for a WebKit that cannot run the
 *  bare one (`workerNeedsPolyfills`). Order matters: polyfills first. */
import "./pdfPolyfills";
import "pdfjs-dist/legacy/build/pdf.worker.min.mjs";
