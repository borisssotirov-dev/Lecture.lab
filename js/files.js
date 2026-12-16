// Reading lecture files into plain text. PDF parsing uses Mozilla's pdf.js, loaded on demand.

import { normalizeText } from './text.js';

// pdf.js 4.10.38 is vendored in /vendor so PDFs can be read offline and without a CDN.
const PDFJS = new URL('../vendor/pdfjs/pdf.min.mjs', import.meta.url).href;
const PDFJS_WORKER = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

let pdfjsPromise;
function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import(PDFJS).then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
      return lib;
    });
    pdfjsPromise.catch(() => (pdfjsPromise = null));
  }
  return pdfjsPromise;
}

/** Rebuild lines from pdf.js text items, using their y-position to detect line breaks. */
function itemsToText(items) {
  let out = '';
  let lastY = null;
  for (const it of items) {
    if (!('str' in it)) continue;
    const y = it.transform ? Math.round(it.transform[5]) : null;
    if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) out += '\n';
    else if (out && !out.endsWith(' ') && it.str && !it.str.startsWith(' ')) out += ' ';
    out += it.str;
    if (it.hasEOL) out += '\n';
    lastY = y;
  }
  return out;
}

export async function readPdf(file, onProgress) {
  let lib;
  try {
    lib = await loadPdfJs();
  } catch {
    throw new Error('The PDF reader could not load. Reload the app and try again.');
  }
  const data = new Uint8Array(await file.arrayBuffer());
  const pdf = await lib.getDocument({ data }).promise;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    onProgress?.(`Reading page ${i} of ${pdf.numPages}`);
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    pages.push(itemsToText(content.items));
  }
  const text = normalizeText(pages.join('\n\n'));
  if (text.replace(/\s/g, '').length < 50) {
    throw new Error('This PDF has almost no selectable text. It is probably scanned images; run OCR on it first or paste the text.');
  }
  return { text, pages: pdf.numPages };
}

/**
 * File names from course platforms are often codes like "lecture5" or "VL_03_final".
 * If the file name has no spaces, prefer the first line of the slides when it looks like a title.
 */
export function pickTitle(fileStem, text) {
  const cleaned = fileStem.replace(/[_-]+/g, ' ').trim();
  const first = (String(text).split('\n').find((l) => l.trim()) || '').trim();
  const looksLikeTitle = first.length >= 4 && first.length <= 80 && /\p{L}{3}/u.test(first) && !/[.!?]$/.test(first);
  return !/\s/.test(fileStem) && looksLikeTitle ? first : cleaned;
}

export async function readLectureFile(file, onProgress) {
  const name = file.name || 'Lecture';
  const stem = name.replace(/\.[^.]+$/, '');
  const title = stem.replace(/[_-]+/g, ' ').trim();
  if (/\.pdf$/i.test(name) || file.type === 'application/pdf') {
    const pdf = await readPdf(file, onProgress);
    return { title: pickTitle(stem, pdf.text), ...pdf, source: name };
  }
  if (/\.(txt|md|markdown|csv|tex)$/i.test(name) || (file.type || '').startsWith('text/')) {
    return { title, text: normalizeText(await file.text()), pages: null, source: name };
  }
  throw new Error(`"${name}" is not supported. Use a PDF, a text file or paste the text.`);
}

export function download(filename, content, type = 'application/json') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
