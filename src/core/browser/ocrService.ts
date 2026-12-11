import fs from 'node:fs';
import path from 'node:path';
import { createWorker, OEM, type Worker } from 'tesseract.js';

let sharedWorkerPromise: Promise<Worker> | null = null;

const LOCAL_TESSDATA_DIR = path.join(process.cwd(), 'data', 'tessdata');

function localLanguages(): string[] {
  if (!fs.existsSync(LOCAL_TESSDATA_DIR)) return [];
  return ['eng', 'hin'].filter((lang) =>
    fs.existsSync(path.join(LOCAL_TESSDATA_DIR, `${lang}.traineddata`))
  );
}

async function createBestWorker(): Promise<Worker> {
  const local = localLanguages();
  if (local.length > 0) {
    try {
      return await createWorker(local.join('+'), OEM.LSTM_ONLY, {
        langPath: LOCAL_TESSDATA_DIR,
        gzip: false,
      });
    } catch {
      // Fall back to default tesseract.js language loader
    }
  }
  return await createWorker('eng');
}

async function getOcrWorker(): Promise<Worker> {
  if (!sharedWorkerPromise) {
    sharedWorkerPromise = createBestWorker();
  }
  return sharedWorkerPromise;
}

export interface OcrResult {
  text: string;
  lines: string[];
  elements: Array<{
    text: string;
    bbox: { x0: number; y0: number; x1: number; y1: number };
    confidence: number;
  }>;
}

/**
 * Lazy-loaded local OCR for reading canvas/chart/image text from browser screenshots.
 * Never initializes Tesseract until an image buffer is actually passed.
 */
export async function recognizeScreen(imageBuffer: Buffer): Promise<OcrResult> {
  try {
    const worker = await getOcrWorker();
    const ret = await worker.recognize(imageBuffer, {}, { blocks: true });
    const text = (ret.data.text || '').trim();
    const lines: string[] = [];
    const elements: OcrResult['elements'] = [];

    if (ret.data.blocks) {
      for (const block of ret.data.blocks) {
        for (const para of block.paragraphs || []) {
          for (const line of para.lines || []) {
            const lineText = (line.text || '').trim();
            if (lineText) lines.push(lineText);
            for (const word of line.words || []) {
              const clean = (word.text || '').trim();
              if (clean.length > 1 && word.confidence > 50) {
                elements.push({
                  text: clean,
                  bbox: word.bbox,
                  confidence: word.confidence,
                });
              }
            }
          }
        }
      }
    }

    if (lines.length === 0 && text) {
      lines.push(...text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
    }

    return { text, lines, elements };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      text: `[OCR unavailable: ${msg}]`,
      lines: [],
      elements: [],
    };
  }
}
