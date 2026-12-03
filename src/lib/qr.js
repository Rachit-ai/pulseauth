/**
 * @file qr.js — QR decoding (image files, pasted images, camera frames) and QR rendering for
 * the transfer screen (spec §5.1, §5.2 and §7).
 *
 * `jsqr` and `qrcode-generator` are loaded with dynamic import() only when a QR feature opens
 * (spec §2) and cached afterwards. DOM and canvas APIs are touched only inside functions, so the
 * module imports cleanly in Node. A picture of a QR code IS the secret: every canvas used here
 * is wiped, every ImageBitmap closed and every object URL revoked as soon as decoding ends.
 * Clearing memory from JavaScript is best effort; the browser may keep copies we cannot reach.
 */

/** @typedef {'NOT_IMAGE'|'TOO_BIG'|'TOO_LARGE_DIMENSIONS'|'NO_QR'|'LOAD_FAILED'} QrErrorCode */

/** Thrown by every function here. `.message` is safe to show and never contains QR content. */
export class QrError extends Error {
  /**
   * @param {QrErrorCode} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'QrError';
    /** @type {QrErrorCode} */
    this.code = code;
  }
}

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGE_DIMENSION = 4096;

/** Smallest on-screen size of a rendered QR code, in CSS pixels (spec §7). */
const MIN_QR_CSS_SIZE = 240;
const EC_LEVELS = ['L', 'M', 'Q', 'H'];

/**
 * Still-image decoding passes, in order: [longest side in px, jsQR inversionAttempts].
 * Infinity is the original size. Images are only ever scaled down; duplicate sizes are skipped.
 * @type {Array<[number, 'dontInvert'|'attemptBoth']>}
 */
const DECODE_PASSES = [
  [1024, 'dontInvert'],
  [2048, 'dontInvert'],
  [600, 'dontInvert'],
  [Infinity, 'dontInvert'],
  [1024, 'attemptBoth'],
  [Infinity, 'attemptBoth'],
];

/** @type {Promise<Function>|null} */
let jsQrPromise = null;
/** @type {Promise<Function>|null} */
let qrGeneratorPromise = null;

/**
 * Loads jsQR on first use (its own chunk) and returns the `jsQR(data, width, height, options)`
 * function. A failed load is not cached, so the next call retries.
 * @returns {Promise<Function>}
 */
export async function loadJsQR() {
  if (!jsQrPromise) {
    jsQrPromise = import('jsqr')
      .then((mod) => {
        const jsQR = pickFunction(mod);
        if (!jsQR) throw new Error('jsqr has no callable export');
        return jsQR;
      })
      .catch((error) => {
        jsQrPromise = null;
        throw toLoadError(error, 'The QR reader could not be loaded. Reload the page and try again.');
      });
  }
  return jsQrPromise;
}

/**
 * Loads qrcode-generator on first use and returns its `qrcode(typeNumber, ecLevel)` factory,
 * configured to encode text as UTF-8 in 'Byte' mode. A failed load is not cached.
 * @returns {Promise<Function>}
 */
export async function loadQrGenerator() {
  if (!qrGeneratorPromise) {
    qrGeneratorPromise = import('qrcode-generator')
      .then((mod) => {
        const factory = pickFunction(mod) ?? (mod && typeof mod.qrcode === 'function' ? mod.qrcode : null);
        if (!factory) throw new Error('qrcode-generator has no callable export');
        // The CommonJS build ships stringToBytesFuncs['UTF-8']; the 2.x ESM build does not and
        // defaults to Latin-1, which would corrupt any non-ASCII text, so fall back to
        // TextEncoder. (jsQR reads byte-mode data as UTF-8.)
        const utf8 = factory.stringToBytesFuncs ? factory.stringToBytesFuncs['UTF-8'] : undefined;
        factory.stringToBytes = typeof utf8 === 'function' ? utf8 : utf8Bytes;
        return factory;
      })
      .catch((error) => {
        qrGeneratorPromise = null;
        throw toLoadError(error, 'The QR code generator could not be loaded. Reload the page and try again.');
      });
  }
  return qrGeneratorPromise;
}

/**
 * Decodes the QR code in an image File / Blob / pasted clipboard image and returns its text.
 * Checks type and size first, decodes with createImageBitmap (falling back to an <img> from a
 * blob: URL where that fails, e.g. SVG), rejects images over 4096 px on a side, then tries
 * several scales with inversionAttempts 'dontInvert' and finally 'attemptBoth'.
 * @param {Blob} blob
 * @returns {Promise<string>}
 * @throws {QrError}
 */
export async function decodeQrFromBlob(blob) {
  if (!isBlobLike(blob) || !/^image\//i.test(blob.type)) {
    throw new QrError(
      'NOT_IMAGE',
      'That file is not an image. Choose a screenshot or photo of the QR code (PNG, JPEG, GIF or WebP).',
    );
  }
  if (blob.size > MAX_IMAGE_BYTES) {
    throw new QrError(
      'TOO_BIG',
      'That image is larger than 10 MB. Use a screenshot or crop it to the QR code.',
    );
  }
  const jsQR = await loadJsQR();

  /** @type {ImageBitmap|null} */
  let bitmap = null;
  /** @type {string|null} */
  let objectUrl = null;
  /** @type {HTMLImageElement|null} */
  let imageElement = null;
  /** @type {HTMLCanvasElement|OffscreenCanvas|null} */
  let workCanvas = null;
  try {
    /** @type {CanvasImageSource} */
    let source;
    let width = 0;
    let height = 0;
    bitmap = await createBitmap(blob);
    if (bitmap) {
      source = bitmap;
      width = bitmap.width;
      height = bitmap.height;
    } else {
      objectUrl = createObjectUrl(blob);
      imageElement = objectUrl ? await loadImageElement(objectUrl) : null;
      if (!imageElement) throw loadFailed();
      source = imageElement;
      width = imageElement.naturalWidth;
      height = imageElement.naturalHeight;
    }
    if (!(width > 0 && height > 0)) throw loadFailed();
    if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
      throw new QrError(
        'TOO_LARGE_DIMENSIONS',
        'That image is larger than 4096 pixels on a side. Take a screenshot of just the QR code or crop the image, then try again.',
      );
    }

    const work = createWorkCanvas();
    workCanvas = work.canvas;
    for (const pass of planPasses(width, height)) {
      const text = decodePass(jsQR, work.canvas, work.ctx, source, pass);
      if (text !== null) return text;
      await nextTask(); // keep the page responsive between passes
    }
    throw new QrError('NO_QR', 'No QR code found in this image.');
  } catch (error) {
    // drawImage / getImageData can still fail (detached bitmap, tainted canvas, out of memory).
    throw error instanceof QrError ? error : loadFailed();
  } finally {
    if (workCanvas) wipeCanvas(workCanvas);
    if (bitmap) {
      try {
        bitmap.close();
      } catch {
        // already closed
      }
    }
    // Let the <img> fallback drop its decoded picture now rather than at garbage collection.
    // Removing `src` (unlike setting it to '') never starts a request.
    if (imageElement) imageElement.removeAttribute('src');
    if (objectUrl) {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // nothing left to release
      }
    }
  }
}

/**
 * Camera-loop helper: reads the current frame from `ctx` and returns the QR text or null.
 * Never throws (a bad frame just yields null) and zero-fills its pixel copy afterwards.
 * @param {Function} jsQR from loadJsQR()
 * @param {CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D} ctx
 * @param {number} width
 * @param {number} height
 * @returns {string|null}
 */
export function decodeFrame(jsQR, ctx, width, height) {
  if (typeof jsQR !== 'function' || !ctx || !(width > 0) || !(height > 0)) return null;
  let image = null;
  try {
    image = ctx.getImageData(0, 0, width, height);
    return resultText(jsQR(image.data, width, height, { inversionAttempts: 'dontInvert' }));
  } catch {
    return null;
  } finally {
    if (image) image.data.fill(0);
  }
}

/**
 * Draws `text` as a QR code: black modules on white, including the quiet zone, in both themes.
 * Each module is a whole number of device pixels, so edges stay crisp at any devicePixelRatio;
 * the CSS size is set close to `size` (never below 240 px) through canvas.style.
 * @param {HTMLCanvasElement} canvas
 * @param {string} text
 * @param {{ size?: number, margin?: number, ecLevel?: 'L'|'M'|'Q'|'H' }} [options]
 * @returns {Promise<{ moduleCount: number, pixelSize: number, cssSize: number }>}
 * @throws {QrError} TOO_BIG when the text does not fit in any QR version
 */
export async function renderQrToCanvas(canvas, text, { size = 280, margin = 4, ecLevel = 'M' } = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') {
    throw new TypeError('renderQrToCanvas needs a canvas element.');
  }
  const qrcode = await loadQrGenerator();
  // Type number 0 = the smallest QR version that fits the data.
  const qr = qrcode(0, EC_LEVELS.includes(ecLevel) ? ecLevel : 'M');
  try {
    qr.addData(String(text), 'Byte');
    qr.make();
  } catch {
    // qrcode-generator throws plain strings ("code length overflow …") when the data cannot fit
    // in any QR version (40 is the largest).
    throw new QrError('TOO_BIG', 'This is too much data for a single QR code.');
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new QrError('LOAD_FAILED', 'This browser cannot draw the QR code.');

  const count = qr.getModuleCount();
  const quietZone = Number.isInteger(margin) && margin >= 0 ? margin : 4;
  const modules = count + 2 * quietZone;
  const ratio = pixelRatio();
  const target = Math.max(MIN_QR_CSS_SIZE, Number.isFinite(size) ? size : 280);
  const modulePx = Math.max(
    1,
    Math.ceil((MIN_QR_CSS_SIZE * ratio) / modules), // never smaller than 240 CSS px
    Math.round((target * ratio) / modules), // as close to `size` as whole pixels allow
  );
  const pixelSize = modulePx * modules;
  const cssSize = pixelSize / ratio;

  canvas.width = pixelSize;
  canvas.height = pixelSize;
  if (canvas.style) {
    // CSSOM writes are allowed by the CSP (style-src 'self' only blocks style elements/attrs).
    canvas.style.width = `${cssSize}px`;
    canvas.style.height = `${cssSize}px`;
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, pixelSize, pixelSize);
  ctx.fillStyle = '#000000';
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (qr.isDark(row, col)) {
        ctx.fillRect((col + quietZone) * modulePx, (row + quietZone) * modulePx, modulePx, modulePx);
      }
    }
  }
  return { moduleCount: count, pixelSize, cssSize };
}

/**
 * Clears a canvas and shrinks its backing store to 0×0 (best effort).
 * @param {HTMLCanvasElement|OffscreenCanvas|null|undefined} canvas
 */
export function wipeCanvas(canvas) {
  if (!canvas) return;
  try {
    const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  } catch {
    // a canvas bound to another context type cannot be cleared this way
  }
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // best effort
  }
}

// ---------------------------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------------------------

/** Returns the callable export of a dynamically imported CommonJS or ES module. */
function pickFunction(mod) {
  if (typeof mod === 'function') return mod;
  if (mod && typeof mod.default === 'function') return mod.default;
  if (mod && mod.default && typeof mod.default.default === 'function') return mod.default.default;
  return null;
}

/** @param {string} text @returns {number[]} UTF-8 bytes */
function utf8Bytes(text) {
  return Array.from(new TextEncoder().encode(text));
}

/** @param {unknown} error @param {string} message */
function toLoadError(error, message) {
  return error instanceof QrError ? error : new QrError('LOAD_FAILED', message);
}

function loadFailed() {
  return new QrError(
    'LOAD_FAILED',
    "That image couldn't be opened. Try a PNG or JPEG screenshot of the QR code.",
  );
}

/** @param {unknown} value */
function isBlobLike(value) {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof /** @type {Blob} */ (value).size === 'number' &&
    typeof /** @type {Blob} */ (value).type === 'string'
  );
}

/** @param {Blob} blob @returns {Promise<ImageBitmap|null>} */
async function createBitmap(blob) {
  if (typeof createImageBitmap !== 'function') return null;
  try {
    return await createImageBitmap(blob);
  } catch {
    return null;
  }
}

/** blob: URL for the <img> fallback, or null where there is no DOM image support. */
function createObjectUrl(blob) {
  if (typeof Image !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null;
  }
  try {
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

/** @param {string} url @returns {Promise<HTMLImageElement|null>} */
function loadImageElement(url) {
  return new Promise((resolve) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

/**
 * Off-DOM canvas for reading pixels: OffscreenCanvas when it supports 2D, else a detached
 * <canvas>. willReadFrequently keeps getImageData on the CPU path.
 */
function createWorkCanvas() {
  const options = { willReadFrequently: true };
  if (typeof OffscreenCanvas === 'function') {
    try {
      const canvas = new OffscreenCanvas(1, 1);
      const ctx = canvas.getContext('2d', options);
      if (ctx) return { canvas, ctx };
    } catch {
      // fall through to a DOM canvas
    }
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', options);
    if (ctx) return { canvas, ctx };
  }
  throw new QrError('LOAD_FAILED', 'This browser cannot read images here. Enter the key manually instead.');
}

/**
 * @param {number} width
 * @param {number} height
 * @returns {Array<{ width: number, height: number, inversionAttempts: 'dontInvert'|'attemptBoth' }>}
 */
function planPasses(width, height) {
  const longest = Math.max(width, height);
  const seen = new Set();
  const passes = [];
  for (const [limit, inversionAttempts] of DECODE_PASSES) {
    const scale = Math.min(1, limit / longest);
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const key = `${w}x${h}:${inversionAttempts}`;
    if (!seen.has(key)) {
      seen.add(key);
      passes.push({ width: w, height: h, inversionAttempts });
    }
  }
  return passes;
}

/** One decoding attempt at one size; returns the QR text or null. */
function decodePass(jsQR, canvas, ctx, source, { width, height, inversionAttempts }) {
  canvas.width = width; // resizing also clears the pixels and resets the context state
  canvas.height = height;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // Transparent pixels read back as black: paint white first so dark-on-transparent codes work.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(source, 0, 0, width, height);
  const image = ctx.getImageData(0, 0, width, height);
  try {
    return resultText(jsQR(image.data, width, height, { inversionAttempts }));
  } catch {
    return null;
  } finally {
    image.data.fill(0);
  }
}

/** Text of a jsQR result, or null. */
function resultText(result) {
  if (!result) return null;
  if (typeof result.data === 'string' && result.data !== '') return result.data;
  // jsQR leaves `data` empty when byte-mode content is not valid UTF-8 (the QR default charset
  // is ISO-8859-1), so read the raw bytes as Latin-1 instead.
  if (Array.isArray(result.binaryData) && result.binaryData.length > 0) {
    return String.fromCharCode(...result.binaryData);
  }
  return null;
}

/** devicePixelRatio clamped to [1, 4] (1 outside browsers). */
function pixelRatio() {
  const ratio = Number(globalThis.devicePixelRatio);
  return Number.isFinite(ratio) && ratio > 0 ? Math.min(Math.max(ratio, 1), 4) : 1;
}

function nextTask() {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}
