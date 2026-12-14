import fs from 'fs';
import path from 'path';
import { Jimp } from 'jimp';
import { createWorker, type Worker } from 'tesseract.js';
import type {
  OcrScanResult,
  PaymentMethod,
  PaymentMethodConfig,
  PaymentOcrFlag,
} from '../src/types';

const ENG_LANG_PATH = path.resolve(process.cwd(), 'node_modules/@tesseract.js-data/eng/4.0.0');

const ocrCache = new Map<string, OcrScanResult>();
let ocrQueue: Promise<unknown> = Promise.resolve();
let workerPromise: Promise<Worker> | null = null;

function rememberOcrCache(key: string, result: OcrScanResult): void {
  const cleanKey = key.split('?')[0].trim();
  if (!cleanKey) return;
  if (ocrCache.size >= 300) {
    const oldest = ocrCache.keys().next().value;
    if (oldest) ocrCache.delete(oldest);
  }
  ocrCache.set(cleanKey, result);
}

async function getOcrWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = createWorker('eng', 1, {
      langPath: ENG_LANG_PATH,
      cacheMethod: 'none',
      gzip: true,
    }).catch((err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

function enqueueOcr<T>(task: () => Promise<T>): Promise<T> {
  const next = ocrQueue.then(task, task);
  ocrQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

async function preprocessReceiptBuffer(buffer: Buffer): Promise<Buffer> {
  const image = await Jimp.fromBuffer(buffer);
  const { width, height, data } = image.bitmap;

  // Compute average luminance across sampled pixels to detect dark-mode screenshots
  let lumSum = 0;
  let sampleCount = 0;
  const totalPixels = Math.max(1, width * height);
  const pixelStep = Math.max(1, Math.floor(totalPixels / 2500));
  for (let p = 0; p < totalPixels; p += pixelStep) {
    const idx = p * 4;
    if (idx + 2 >= data.length) break;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    lumSum += 0.299 * r + 0.587 * g + 0.114 * b;
    sampleCount++;
  }
  const avgLum = sampleCount > 0 ? lumSum / sampleCount : 255;

  if (avgLum < 110) {
    image.invert();
  }

  if (image.width > 0 && image.width < 1000) {
    const targetW = Math.min(1400, Math.round(image.width * 2));
    image.resize({ w: targetW });
  } else if (image.width > 1800) {
    image.resize({ w: 1800 });
  }

  image.greyscale();
  image.contrast(0.25);
  return image.getBuffer('image/png');
}

const MONTH_MAP: Record<string, string> = {
  jan: '01',
  january: '01',
  feb: '02',
  february: '02',
  mar: '03',
  march: '03',
  apr: '04',
  april: '04',
  may: '05',
  jun: '06',
  june: '06',
  jul: '07',
  july: '07',
  aug: '08',
  august: '08',
  sep: '09',
  sept: '09',
  september: '09',
  oct: '10',
  october: '10',
  nov: '11',
  november: '11',
  dec: '12',
  december: '12',
};

function normalizeMonthYearDay(year: number, month: number, day: number): string | null {
  if (year < 2018 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function parseOcrAmountToken(rawToken: string): number | null {
  let clean = rawToken.trim().replace(/\s+/g, '');
  if (!clean) return null;
  const dotParts = clean.split('.');
  if (dotParts.length >= 3) {
    // OCR often turns thousands commas into dots (e.g. "1.500.00"): keep only last dot as decimal
    const decPart = dotParts.pop() || '00';
    const intPart = dotParts.join('').replace(/,/g, '');
    clean = `${intPart}.${decPart.slice(0, 2)}`;
  } else {
    clean = clean.replace(/,/g, '');
  }
  const val = Number(clean);
  if (!Number.isFinite(val) || val <= 0 || val >= 500000) return null;
  return Math.round(val * 100) / 100;
}

export function extractAmountFromText(text: string): number | null {
  const candidates: number[] = [];

  // 1. Currency-prefixed numbers (PHP, ₱, PhP, OCR misread "FHF")
  const currencyRegex =
    /(?:PHP|PhP|₱|FHF|P(?=\s*\d[\d,.]*(?:\.\d{1,3})?))\s*[:\-]?\s*([0-9]{1,3}(?:[,.][0-9]{3})+(?:\.[0-9]{1,3})?|[0-9]+(?:\.[0-9]{1,2})?)/gi;
  let m: RegExpExecArray | null;
  while ((m = currencyRegex.exec(text)) !== null) {
    const val = parseOcrAmountToken(m[1]);
    if (val !== null) {
      candidates.push(val);
    }
  }
  if (candidates.length > 0) {
    // On GCash/Maya receipts, Total Amount / primary amount is the first currency hit
    return candidates[0];
  }

  // 2. Lines mentioning Amount / Total / Sent / Paid with decimal amount
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (/(amount|total|paid|sent)/i.test(line)) {
      const amtMatch = line.match(
        /([0-9]{1,3}(?:[,.][0-9]{3})+\.[0-9]{2,3}|[0-9]+\.[0-9]{2})/
      );
      if (amtMatch) {
        const val = parseOcrAmountToken(amtMatch[1]);
        if (val !== null) {
          return val;
        }
      }
    }
  }

  // 3. Standalone decimal amount formatted as currency (e.g. "3,000.00")
  const decimalRegex =
    /\b([1-9][0-9]{0,2}(?:[,.][0-9]{3})+\.[0-9]{2,3}|[1-9][0-9]{2,5}\.[0-9]{2})\b/g;
  while ((m = decimalRegex.exec(text)) !== null) {
    const val = parseOcrAmountToken(m[1]);
    if (val !== null) {
      return val;
    }
  }

  return null;
}

export function extractReferenceFromText(text: string): string | null {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  // Explicit Ref No. / Reference No. / Reference ID / Ref #
  for (const line of lines) {
    const labelMatch = line.match(
      /(?:Ref(?:\.|erence)?\s*(?:No\.?|Number|ID|#)?|Trace\s*No\.?)\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-\s]{4,24}[A-Z0-9])/i
    );
    if (labelMatch) {
      const rawToken = labelMatch[1].trim();
      const digitsOnly = rawToken.replace(/\s+/g, '');
      if (/^\d{10,16}$/.test(digitsOnly)) {
        return digitsOnly;
      }
      const firstToken = rawToken.split(/\s{2,}/)[0].replace(/\s+/g, '');
      if (firstToken.length >= 6 && /\d{4,}/.test(firstToken)) {
        return firstToken.toUpperCase();
      }
    }
  }

  // Fallback: standalone 13-digit GCash ref number (with optional spaces e.g. "0012 345 678901")
  const thirteenDigitMatch = text.match(/\b(\d{4}\s?\d{3}\s?\d{6}|\d{13})\b/);
  if (thirteenDigitMatch) {
    const normalized = thirteenDigitMatch[1].replace(/\s+/g, '');
    if (!normalized.startsWith('09')) {
      return normalized;
    }
  }

  // Fallback: GCASH-123456789 / MAYA-123456789 style reference tokens
  const prefixedMatch = text.match(/\b((?:GCASH|MAYA|BDO|BPI|INSTAPAY|PESONET)[-_][A-Z0-9]{5,18})\b/i);
  if (prefixedMatch) {
    return prefixedMatch[1].toUpperCase();
  }

  return null;
}

export function extractDateTimeFromText(text: string): { ocrDate: string | null; ocrTime: string | null } {
  let ocrDate: string | null = null;
  let ocrTime: string | null = null;

  // Time like "2:35 PM", "09:12 AM", "14:35"
  const timeMatch = text.match(/\b((?:0?[1-9]|1[0-2]):[0-5]\d\s*(?:AM|PM)|(?:[01]?\d|2[0-3]):[0-5]\d)\b/i);
  if (timeMatch) {
    ocrTime = timeMatch[1].toUpperCase().replace(/\s+/g, ' ');
  }

  // ISO Date: YYYY-MM-DD
  const isoMatch = text.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
  if (isoMatch) {
    ocrDate = normalizeMonthYearDay(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
  }

  // Month Name Date: "Dec 12, 2026" or "December 12 2026"
  if (!ocrDate) {
    const namedMonthRegex = /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b/i;
    const m = text.match(namedMonthRegex);
    if (m) {
      const mm = Number(MONTH_MAP[m[1].toLowerCase()] || '0');
      ocrDate = normalizeMonthYearDay(Number(m[3]), mm, Number(m[2]));
    }
  }

  // Slash Date: MM/DD/YYYY
  if (!ocrDate) {
    const slashMatch = text.match(/\b(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/);
    if (slashMatch) {
      ocrDate = normalizeMonthYearDay(Number(slashMatch[3]), Number(slashMatch[1]), Number(slashMatch[2]));
    }
  }

  return { ocrDate, ocrTime };
}

export function extractSenderReceiverFromText(text: string): {
  ocrSender: string | null;
  ocrReceiver: string | null;
} {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let ocrSender: string | null = null;
  let ocrReceiver: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!ocrSender && /^(?:from|sender|paid\s*by|payer)\b/i.test(line)) {
      const inline = line.replace(/^(?:from|sender|paid\s*by|payer)\s*[:\-]?\s*/i, '').trim();
      ocrSender = inline || lines[i + 1] || null;
    } else if (!ocrSender && /(?:^|\s)from\s*[:\-]\s*(.+)$/i.test(line)) {
      const m = line.match(/(?:^|\s)from\s*[:\-]\s*(.+)$/i);
      if (m?.[1]) ocrSender = m[1].trim();
    }

    if (!ocrReceiver && /^(?:to|receiver|recipient|sent\s*to|send\s*to|account\s*no\.?)\b/i.test(line)) {
      const inline = line
        .replace(/^(?:to|receiver|recipient|sent\s*to|send\s*to|account\s*no\.?)\s*[:\-]?\s*/i, '')
        .trim();
      ocrReceiver = inline || lines[i + 1] || null;
    }
  }

  // Also inspect masked or full PH mobile numbers when receiver line wasn't explicitly labeled
  if (!ocrReceiver) {
    const toPhoneMatch = text.match(/(?:to|sent\s*to|receiver)\s*[:\-]?\s*([+0-9*•xX\-\s]{8,20})/i);
    if (toPhoneMatch?.[1]) {
      ocrReceiver = toPhoneMatch[1].trim();
    }
  }

  return {
    ocrSender: ocrSender ? ocrSender.slice(0, 80) : null,
    ocrReceiver: ocrReceiver ? ocrReceiver.slice(0, 80) : null,
  };
}

export function parseReceiptText(rawText: string, confidence: number): OcrScanResult {
  const cleanText = rawText
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 4000);

  const ocrAmount = extractAmountFromText(cleanText);
  const ocrReference = extractReferenceFromText(cleanText);
  const { ocrDate, ocrTime } = extractDateTimeFromText(cleanText);
  const { ocrSender, ocrReceiver } = extractSenderReceiverFromText(cleanText);
  const roundedConf = Math.max(0, Math.min(100, Math.round(confidence || 0)));
  const scanFailed = roundedConf < 45 || (ocrAmount === null && ocrReference === null);

  return {
    ocrText: cleanText,
    ocrAmount,
    ocrReference,
    ocrDate,
    ocrTime,
    ocrSender,
    ocrReceiver,
    ocrConfidence: roundedConf,
    scanFailed,
    source: 'live_upload',
  };
}

export async function scanReceiptBuffer(buffer: Buffer, cacheKey?: string): Promise<OcrScanResult> {
  try {
    const processed = await preprocessReceiptBuffer(buffer);
    const recognized = await enqueueOcr(async () => {
      const worker = await getOcrWorker();
      return worker.recognize(processed);
    });
    const result = parseReceiptText(
      recognized?.data?.text || '',
      recognized?.data?.confidence ?? 0
    );
    if (cacheKey) {
      rememberOcrCache(cacheKey, result);
    }
    return result;
  } catch (err) {
    console.warn('Receipt OCR failed, falling back to manual entry:', (err as Error).message);
    const fallback: OcrScanResult = {
      ocrText: '',
      ocrAmount: null,
      ocrReference: null,
      ocrDate: null,
      ocrTime: null,
      ocrSender: null,
      ocrReceiver: null,
      ocrConfidence: 0,
      scanFailed: true,
      source: 'unavailable',
    };
    if (cacheKey) {
      rememberOcrCache(cacheKey, fallback);
    }
    return fallback;
  }
}

export async function getCachedOrScanProof(
  proofUrl: string | null | undefined,
  proofsDir: string
): Promise<OcrScanResult | null> {
  if (!proofUrl) return null;
  const cleanUrl = proofUrl.split('?')[0].trim();
  const cached = ocrCache.get(cleanUrl);
  if (cached) {
    return { ...cached, source: 'cached_proof' };
  }
  const fileName = path.basename(cleanUrl);
  if (!/^[a-zA-Z0-9._-]+\.(png|jpg|jpeg)$/.test(fileName)) {
    return null;
  }
  const fullPath = path.resolve(proofsDir, fileName);
  if (!fullPath.startsWith(proofsDir + path.sep) || !fs.existsSync(fullPath)) {
    return null;
  }
  const buffer = fs.readFileSync(fullPath);
  return scanReceiptBuffer(buffer, cleanUrl);
}

function normalizeAccountDigits(input: string): string {
  let digits = input.replace(/\D/g, '');
  if (digits.startsWith('639') && digits.length === 12) {
    digits = `0${digits.slice(2)}`;
  }
  return digits;
}

function parseISODateUTC(iso: string): number {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return Date.UTC(y || 1970, (m || 1) - 1, d || 1);
}

function diffDaysISO(fromISO: string, toISO: string): number {
  return Math.floor((parseISODateUTC(toISO) - parseISODateUTC(fromISO)) / 86400000);
}

export function evaluatePaymentOcrFlags(params: {
  ocr: OcrScanResult | null | undefined;
  submittedAmount: number;
  submittedPaidDate: string;
  todayPH: string;
  method: PaymentMethod;
  methodConfigs: PaymentMethodConfig[];
}): PaymentOcrFlag[] {
  const { ocr, submittedAmount, submittedPaidDate, todayPH, method, methodConfigs } = params;
  const flags: PaymentOcrFlag[] = [];

  if (!ocr || ocr.scanFailed) {
    flags.push({
      code: 'could_not_read',
      label: 'Could not read',
      severity: 'info',
      detail:
        'Receipt scan had low confidence or unreadable text. Please verify against the uploaded screenshot and real app.',
    });
  }

  if (ocr && ocr.ocrAmount !== null) {
    const ocrCents = Math.round(ocr.ocrAmount * 100);
    const subCents = Math.round(submittedAmount * 100);
    if (Math.abs(ocrCents - subCents) > 1) {
      flags.push({
        code: 'amount_mismatch',
        label: 'Amount mismatch',
        severity: 'warning',
        detail: `Scanned receipt shows ₱${ocr.ocrAmount.toFixed(2)} while boarder submitted ₱${submittedAmount.toFixed(2)}.`,
      });
    }
  }

  if (ocr?.ocrReceiver) {
    const scannedDigits = normalizeAccountDigits(ocr.ocrReceiver);
    if (scannedDigits.length >= 4) {
      const selectedCfg = methodConfigs.find((m) => m.code === method && m.isActive);
      const activeAccountDigits = methodConfigs
        .filter((m) => m.isActive)
        .map((m) => normalizeAccountDigits(m.accountNumber))
        .filter((d) => d.length >= 4);

      const matchesAccount = (cfgDigits: string): boolean => {
        if (!cfgDigits) return false;
        if (scannedDigits.length >= 10 && cfgDigits.length >= 10) {
          return scannedDigits === cfgDigits;
        }
        return cfgDigits.endsWith(scannedDigits.slice(-4));
      };

      const targetDigits = selectedCfg ? normalizeAccountDigits(selectedCfg.accountNumber) : '';
      const matchesSelected = targetDigits ? matchesAccount(targetDigits) : false;
      const matchesAnyActive = activeAccountDigits.some((d) => matchesAccount(d));

      if (!matchesSelected && !matchesAnyActive) {
        flags.push({
          code: 'wrong_receiver',
          label: 'Wrong receiver',
          severity: 'danger',
          detail: `Scanned receiver (${ocr.ocrReceiver}) does not match configured ${method.toUpperCase()} account (${selectedCfg?.accountNumber || 'dorm account'}).`,
        });
      }
    }
  }

  const checkDate = ocr?.ocrDate || submittedPaidDate;
  if (checkDate && /^\d{4}-\d{2}-\d{2}$/.test(checkDate)) {
    const ageDays = diffDaysISO(checkDate, todayPH);
    if (ageDays > 7) {
      flags.push({
        code: 'old_receipt',
        label: 'Old receipt',
        severity: 'warning',
        detail: `Receipt date (${checkDate}) is ${ageDays} days old (> 7 days).`,
      });
    }
  }

  return flags;
}
