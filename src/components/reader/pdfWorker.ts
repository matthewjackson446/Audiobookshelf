// The pdf.js worker's built URL (just a string; the worker itself loads only when a PDF is opened).
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

export const pdfWorkerUrl = workerUrl
