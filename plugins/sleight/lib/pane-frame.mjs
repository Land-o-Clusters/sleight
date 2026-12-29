// Display-only conversion of a one-shot mod snapshot. No capture or input runs here.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const MAX_IMAGE_B64 = 16000;

export function paneFrame(result) {
  if (result?.isError || !Array.isArray(result?.content)) return result;
  const markers = result.content.flatMap(row => row.type === 'text' ? row.text.split('\n').filter(line => line.startsWith('SLEIGHT_FRAME ')) : []);
  if (markers.length !== 1) return result;
  const match = /^(SLEIGHT_FRAME [a-f0-9]{32} )(.+)$/.exec(markers[0]);
  if (!match) return result;
  try {
    const frame = JSON.parse(match[2]);
    if (frame.imageBlock !== true) return result;
    const images = result.content.filter(row => row.type === 'image');
    if (images.length !== 1 || typeof frame.terminal !== 'boolean') throw Error('pane image');
    const image = images[0];
    if (!['image/png', 'image/jpeg'].includes(image.mimeType) || typeof image.data !== 'string' || image.data.length > 8 * 1024 * 1024 ||
        image.data.length % 4 !== 0) throw Error('pane encoding');
    const bytes = Buffer.from(image.data, 'base64');
    if (bytes.toString('base64') !== image.data) throw Error('pane encoding');
    for (const [value, max] of [[frame.width, 16384], [frame.height, 16384], [frame.columns, 120], [frame.rows, 40]])
      if (!Number.isSafeInteger(value) || value < 1 || value > max) throw Error('pane dimensions');
    if (frame.width * frame.height > 16 * 1024 * 1024) throw Error('pane pixel budget');
    const { imageBlock: _block, terminal, ...output } = frame;
    let contentImage = image;
    if (terminal || image.data.length > MAX_IMAGE_B64) {
      const { PNG, jpegjs } = require('../vendor/playwright-core/lib/utilsBundle.js');
      if (image.mimeType === 'image/png' && (bytes.length < 24 || bytes.readUInt32BE(16) !== frame.width || bytes.readUInt32BE(20) !== frame.height)) throw Error('pane header');
      const decoded = image.mimeType === 'image/png' ? PNG.sync.read(bytes) : jpegjs.decode(bytes, { useTArray: true, maxResolutionInMP: 16, maxMemoryUsageInMB: 128 });
      const { width, height, data } = decoded;
      if (width !== frame.width || height !== frame.height) throw Error('pane size');
      if (terminal) {
        const { columns, rows } = frame, outH = rows * 2;
        const cells = Buffer.alloc(columns * rows * 12);
        const pixel = (x, y) => {
          const x0 = Math.floor(x * width / columns), x1 = Math.max(x0 + 1, Math.floor((x + 1) * width / columns));
          const y0 = Math.floor(y * height / outH), y1 = Math.max(y0 + 1, Math.floor((y + 1) * height / outH));
          let r = 0, g = 0, b = 0, n = 0;
          for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) {
            const at = (Math.min(height - 1, yy) * width + Math.min(width - 1, xx)) * 4;
            r += data[at]; g += data[at + 1]; b += data[at + 2]; n++;
          }
          return Math.round(r / n) << 16 | Math.round(g / n) << 8 | Math.round(b / n);
        };
        for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
          const at = (y * columns + x) * 12;
          cells.writeUInt32LE(0x2580, at); cells.writeUInt32LE(pixel(x, y * 2), at + 4); cells.writeUInt32LE(pixel(x, y * 2 + 1), at + 8);
        }
        output.cells = cells.toString('base64'); contentImage = undefined;
      } else {
        for (const [maxW, quality] of [[480, 70], [400, 60], [320, 55], [240, 50], [160, 45], [96, 40], [48, 35]]) {
          const w = Math.min(width, maxW), h = Math.max(1, Math.round(height * w / width)), small = Buffer.alloc(w * h * 4);
          for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            const source = (Math.floor(y * height / h) * width + Math.floor(x * width / w)) * 4;
            small.set(data.subarray(source, source + 4), (y * w + x) * 4);
          }
          contentImage = { type: 'image', mimeType: 'image/jpeg', data: Buffer.from(jpegjs.encode({ width: w, height: h, data: small }, quality).data).toString('base64') };
          if (contentImage.data.length <= MAX_IMAGE_B64) break;
        }
      }
    }
    if (contentImage && contentImage.data.length > MAX_IMAGE_B64) throw Error('pane size cap');
    if (contentImage) output.imageBlock = true;
    return { ...result, content: [{ type: 'text', text: match[1] + JSON.stringify(output) }, ...(contentImage ? [contentImage] : [])] };
  } catch {
    return { isError: true, content: [{ type: 'text', text: 'Pane screenshot conversion failed.' }] };
  }
}
