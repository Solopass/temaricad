// Pictures for the PDF writer. A JPEG goes in as it is; a PNG as its pixels, with what is see-through in a mask of its own.
import { unzlibSync, zlibSync } from "fflate";

export interface PdfImage {
  /** What goes inside the image's << >>, without its mask and length. */
  dict: string;
  data: Uint8Array;
  mask?: { dict: string; data: Uint8Array };
}

const bytesOf = (url: string) => Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0));
const dict = (w: number, h: number, space: string, rest: string) => `/Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace ${space} /BitsPerComponent 8 ${rest}`;

/** A PNG or JPEG data URL for a PDF. Null when it can't be read. */
export function pdfImage(url: string): PdfImage | null {
  try {
    const b = bytesOf(url);
    return b[0] === 0xff && b[1] === 0xd8 ? jpeg(b) : png(b);
  } catch {
    return null; // damaged
  }
}

function jpeg(b: Uint8Array): PdfImage | null {
  let adobe = false;
  for (let i = 2; i + 9 < b.length; ) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) {
      i++;
      continue;
    }
    if (m === 0xee && String.fromCharCode(...b.subarray(i + 4, i + 9)) === "Adobe") adobe = true;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      const [h, w, n] = [b[i + 5] * 256 + b[i + 6], b[i + 7] * 256 + b[i + 8], b[i + 9]];
      const space = { 1: "/DeviceGray", 3: "/DeviceRGB", 4: "/DeviceCMYK" }[n];
      return space ? { dict: dict(w, h, space, `/Filter /DCTDecode${n === 4 && adobe ? " /Decode [1 0 1 0 1 0 1 0]" : ""}`), data: b } : null;
    }
    i += 2 + b[i + 2] * 256 + b[i + 3];
  }
  return null;
}

/** Where each pass of an interlaced PNG starts, and its steps. */
const PASSES = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

function png(b: Uint8Array): PdfImage | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (v.getUint32(0) !== 0x89504e47) return null;
  let [w, h, depth, type, interlaced] = [0, 0, 0, 0, false];
  let palette: Uint8Array | undefined;
  let clear: Uint8Array | undefined;
  const parts: Uint8Array[] = [];
  for (let i = 8; i + 8 <= b.length; ) {
    const len = v.getUint32(i);
    const name = String.fromCharCode(...b.subarray(i + 4, i + 8));
    const data = b.subarray(i + 8, i + 8 + len);
    if (name === "IHDR") [w, h, depth, type, interlaced] = [v.getUint32(i + 8), v.getUint32(i + 12), data[8], data[9], data[12] === 1];
    else if (name === "PLTE") palette = data;
    else if (name === "tRNS") clear = data;
    else if (name === "IDAT") parts.push(data);
    else if (name === "IEND") break;
    i += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!channels || !w || !h || w * h > 100_000_000 || (type === 3 && !palette)) return null;
  const packed = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (packed.set(p, at), at + p.length), 0);
  const raw = unzlibSync(packed);

  const gray = type === 0 || type === 4;
  // What a file that was cut short doesn't have stays white.
  const colors = new Uint8Array(w * h * (gray ? 1 : 3)).fill(255);
  const alpha = type >= 4 || clear ? new Uint8Array(w * h).fill(255) : undefined;
  const step = Math.max(1, (channels * depth) >> 3);
  const top = (1 << Math.min(depth, 8)) - 1;
  let at = 0;
  read: for (const [x0, y0, dx, dy] of interlaced ? PASSES : [[0, 0, 1, 1]]) {
    const cols = Math.ceil((w - x0) / dx);
    const rows = Math.ceil((h - y0) / dy);
    if (cols <= 0 || rows <= 0) continue;
    const size = Math.ceil((cols * channels * depth) / 8);
    let above = new Uint8Array(size);
    for (let r = 0; r < rows; r++) {
      const filter = raw[at++];
      const line = raw.slice(at, at + size);
      at += size;
      if (line.length < size) break read;
      for (let i = 0; i < size; i++) {
        const [left, up, corner] = [i >= step ? line[i - step] : 0, above[i], i >= step ? above[i - step] : 0];
        if (filter === 1) line[i] += left;
        else if (filter === 2) line[i] += up;
        else if (filter === 3) line[i] += (left + up) >> 1;
        else if (filter === 4) {
          const p = left + up - corner;
          const [a, u, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
          line[i] += a <= u && a <= c ? left : u <= c ? up : corner;
        }
      }
      above = line;
      // One sample, as it is stored; the high byte of a 16-bit one.
      const sample = (n: number) => (depth === 16 ? line[n * 2] : depth === 8 ? line[n] : (line[(n * depth) >> 3] >> (8 - depth - ((n * depth) & 7))) & top);
      for (let c = 0; c < cols; c++) {
        const to = (y0 + r * dy) * w + x0 + c * dx;
        const n = c * channels;
        if (type === 3) {
          const i = sample(n);
          for (let q = 0; q < 3; q++) colors[to * 3 + q] = palette![i * 3 + q] ?? 0;
          if (alpha) alpha[to] = clear![i] ?? 255;
        } else {
          const s = gray ? 1 : 3;
          for (let q = 0; q < s; q++) colors[to * s + q] = depth < 8 ? (sample(n + q) * 255) / top : sample(n + q);
          if (type >= 4) alpha![to] = sample(n + s);
          // One colour is see-through.
          else if (alpha && Array.from({ length: s }, (_, q) => sample(n + q) === (depth === 16 ? clear![q * 2] : clear![q * 2 + 1])).every(Boolean)) alpha[to] = 0;
        }
      }
    }
  }
  const flat = (data: Uint8Array) => zlibSync(data, { level: 6 });
  return {
    dict: dict(w, h, gray ? "/DeviceGray" : "/DeviceRGB", "/Filter /FlateDecode"),
    data: flat(colors),
    ...(alpha?.some((x) => x < 255) ? { mask: { dict: dict(w, h, "/DeviceGray", "/Filter /FlateDecode"), data: flat(alpha) } } : {}),
  };
}
