import esbuild from 'esbuild';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const distDir = path.resolve(rootDir, 'dist');

// --- Minimal zero-dependency PNG generator for crisp Folio Chat extension icons ---
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createFolioIconPng(size) {
  const pixels = Buffer.alloc(size * size * 4);

  const setPixel = (x, y, r, g, b, a = 255) => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= size || iy < 0 || iy >= size) return;
    const idx = (iy * size + ix) * 4;
    const alpha = a / 255;
    const inv = 1 - alpha;
    pixels[idx] = Math.round(r * alpha + pixels[idx] * inv);
    pixels[idx + 1] = Math.round(g * alpha + pixels[idx + 1] * inv);
    pixels[idx + 2] = Math.round(b * alpha + pixels[idx + 2] * inv);
    pixels[idx + 3] = Math.min(255, Math.round(a + pixels[idx + 3] * inv));
  };

  const radius = size * 0.22;
  const drawCircle = (cx, cy, r, col) => {
    const [cr, cg, cb] = col;
    for (let y = Math.floor(cy - r - 1); y <= Math.ceil(cy + r + 1); y++) {
      for (let x = Math.floor(cx - r - 1); x <= Math.ceil(cx + r + 1); x++) {
        const d = Math.hypot(x - cx, y - cy);
        if (d <= r + 0.6) {
          const alpha = d <= r - 0.5 ? 255 : Math.max(0, Math.min(255, Math.round((r + 0.6 - d) * 230)));
          setPixel(x, y, cr, cg, cb, alpha);
        }
      }
    }
  };

  const drawSegment = (x1, y1, x2, y2, thickness, col) => {
    const [cr, cg, cb] = col;
    const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) * 2));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      drawCircle(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, thickness / 2, [cr, cg, cb]);
    }
  };

  // Rounded blue gradient background
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = Math.max(radius - x, 0, x - (size - 1 - radius));
      const dy = Math.max(radius - y, 0, y - (size - 1 - radius));
      const dist = Math.hypot(dx, dy);
      if (dist <= radius + 0.5) {
        const alpha = dist <= radius - 0.5 ? 255 : Math.max(0, Math.min(255, Math.round((radius + 0.5 - dist) * 255)));
        const t = (x + y) / (2 * size);
        const r = Math.round(37 * (1 - t) + 29 * t);
        const g = Math.round(99 * (1 - t) + 78 * t);
        const b = Math.round(235 * (1 - t) + 216 * t);
        setPixel(x, y, r, g, b, alpha);
      }
    }
  }

  // Crisp white GitBranch glyph
  const stroke = Math.max(1.4, size * 0.095);
  const nodeR = Math.max(1.8, size * 0.11);
  const xLeft = size * 0.33;
  const xRight = size * 0.68;
  const yTop = size * 0.27;
  const yMid = size * 0.53;
  const yBot = size * 0.74;

  // Vertical trunk
  drawSegment(xLeft, yTop, xLeft, yBot, stroke, [255, 255, 255]);
  // Branch curve
  drawSegment(xRight, yTop + size * 0.04, xRight, yMid, stroke, [255, 255, 255]);
  drawSegment(xRight, yMid, xLeft, yBot - size * 0.06, stroke, [255, 255, 255]);
  // Nodes
  drawCircle(xLeft, yTop, nodeR, [255, 255, 255]);
  drawCircle(xLeft, yBot, nodeR, [255, 255, 255]);
  drawCircle(xRight, yTop + size * 0.04, nodeR, [255, 255, 255]);

  // Encode PNG scanlines (filter type 0 per row)
  const raw = Buffer.alloc(size * (1 + size * 4));
  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0;
    pixels.copy(raw, rowStart + 1, y * size * 4, (y + 1) * size * 4);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function buildExtension() {
  if (!fs.existsSync(distDir)) {
    fs.mkdirSync(distDir, { recursive: true });
  }

  // 1a. Bundle MAIN world helper (self-contained IIFE for world: "MAIN", run_at: "document_start")
  await esbuild.build({
    entryPoints: [path.resolve(rootDir, 'src/extension/mainWorld.ts')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome114'],
    outfile: path.resolve(distDir, 'mainWorld.js'),
    minify: true,
  });

  // 1b. Bundle content script (self-contained IIFE for MV3 content_scripts)
  await esbuild.build({
    entryPoints: [path.resolve(rootDir, 'src/extension/content.ts')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome114'],
    outfile: path.resolve(distDir, 'content.js'),
    minify: false,
  });

  // 1c. Bundle SCF preview MAIN-world capture hook (for *.scf.usercontent.goog / *.usercontent.goog subframes)
  await esbuild.build({
    entryPoints: [path.resolve(rootDir, 'src/extension/scfCaptureMain.ts')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome114'],
    outfile: path.resolve(distDir, 'scfCaptureMain.js'),
    minify: true,
  });

  // 1d. Bundle SCF preview isolated-world capture script (all_frames + match_origin_as_fallback)
  await esbuild.build({
    entryPoints: [path.resolve(rootDir, 'src/extension/scfCapture.ts')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome114'],
    outfile: path.resolve(distDir, 'scfCapture.js'),
    minify: true,
  });

  // 2. Bundle MV3 background service worker
  await esbuild.build({
    entryPoints: [path.resolve(rootDir, 'src/extension/background.ts')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['chrome114'],
    outfile: path.resolve(distDir, 'background.js'),
    minify: false,
  });

  // 3. Copy content script CSS
  fs.copyFileSync(
    path.resolve(rootDir, 'src/extension/content.css'),
    path.resolve(distDir, 'content.css')
  );

  // 4. Ensure manifest.json & sandbox.html are in dist/
  fs.copyFileSync(
    path.resolve(rootDir, 'public/manifest.json'),
    path.resolve(distDir, 'manifest.json')
  );
  fs.copyFileSync(
    path.resolve(rootDir, 'public/sandbox.html'),
    path.resolve(distDir, 'sandbox.html')
  );

  // 5. Generate PNG icons in dist/icons/
  const iconsDir = path.resolve(distDir, 'icons');
  fs.mkdirSync(iconsDir, { recursive: true });
  for (const size of [16, 48, 128]) {
    fs.writeFileSync(path.resolve(iconsDir, `icon${size}.png`), createFolioIconPng(size));
  }

  console.log('✓ Folio Chat Chrome Extension built in dist/');
}

buildExtension().catch((err) => {
  console.error('Extension build failed:', err);
  process.exit(1);
});
