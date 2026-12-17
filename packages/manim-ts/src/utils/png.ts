// Non-interlaced RGB8/RGBA8 subset of https://www.w3.org/TR/png-3/.
// Decode sample bytes without color conversion or losing hidden RGB at alpha zero.
import { RasterImage } from "../mobject/types/image.js";
const signature = [137, 80, 78, 71, 13, 10, 26, 10];
const crcTable = Array.from({ length: 256 }, (_, i) => {
  for (let j = 0; j < 8; j++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0);
  return i;
});
function crc(bytes: Uint8Array) {
  let n = -1;
  for (const b of bytes) n = (n >>> 8) ^ (crcTable[(n ^ b) & 255] ?? 0);
  return ~n >>> 0;
}
function paeth(a: number, b: number, c: number) {
  const x = Math.abs(b - c),
    y = Math.abs(a - c),
    z = Math.abs(a + b - 2 * c);
  return x <= y && x <= z ? a : y <= z ? b : c;
}
/** Bounded decoder for single PNGs. Rejects unsupported formats rather than
 * discarding alpha, animation, palette, or interlacing. */
export async function decodePNG(
  input: Uint8Array,
  signal?: AbortSignal,
): Promise<RasterImage> {
  signal?.throwIfAborted();
  if (input.length > 64 * 1024 * 1024)
    throw new RangeError("PNG exceeds 64 MiB input limit");
  if (!signature.every((x, i) => input[i] === x))
    throw new TypeError("Invalid PNG signature");
  const bytes = new Uint8Array(input);
  const view = new DataView(bytes.buffer);
  let pos = 8,
    width = 0,
    height = 0,
    channels = 0,
    ended = false,
    closed = false,
    palette = false;
  const parts: Uint8Array<ArrayBuffer>[] = [];
  while (pos < bytes.length) {
    if (pos + 12 > bytes.length) throw new RangeError("Truncated PNG chunk");
    const length = view.getUint32(pos),
      start = pos + 8,
      end = start + length;
    if (end + 4 > bytes.length) throw new RangeError("Truncated PNG payload");
    const type = String.fromCharCode(...bytes.subarray(pos + 4, start));
    if (
      !/^[a-zA-Z]{2}[A-Z][a-zA-Z]$/.test(type) ||
      crc(bytes.subarray(pos + 4, end)) !== view.getUint32(end)
    )
      throw new Error("Invalid PNG chunk or CRC");
    if (!width && type !== "IHDR") throw new Error("Expected PNG header");
    if (parts.length && type !== "IDAT") closed = true;
    if (type === "IHDR") {
      if (width || length !== 13) throw new Error("Invalid PNG header");
      width = view.getUint32(start);
      height = view.getUint32(start + 4);
      if (!width || !height || width * height > 16777216)
        throw new RangeError("Invalid PNG dimensions or over 16M pixels");
      const color = view.getUint8(start + 9);
      if (
        bytes[start + 8] !== 8 ||
        (color !== 2 && color !== 6) ||
        bytes[start + 10] ||
        bytes[start + 11] ||
        bytes[start + 12]
      )
        throw new Error("Only non-interlaced RGB8/RGBA8 PNG supported");
      channels = color === 2 ? 3 : 4;
    } else if (type === "IDAT") {
      if (closed || parts.length >= 65536)
        throw new Error("Invalid or excessive PNG data chunks");
      parts.push(bytes.subarray(start, end));
    } else if (type === "IEND") {
      if (!parts.length || length || end + 4 !== bytes.length)
        throw new Error("Invalid PNG end");
      ended = true;
    } else if (type === "PLTE") {
      if (palette || parts.length || !length || length % 3 || length > 768)
        throw new Error("Invalid PNG suggested palette");
      palette = true;
    } else if (type === "tRNS" || type === "acTL" || /^[A-Z]/.test(type))
      throw new Error("Unsupported PNG chunk " + type);
    pos = end + 4;
  }
  if (!ended) throw new Error("Missing PNG end");
  const stride = width * channels;
  const raw = new Uint8Array((stride + 1) * height);
  const source = new Blob(parts)
    .stream()
    .pipeThrough(new DecompressionStream("deflate"), { signal });
  let used = 0;
  for await (const chunk of source) {
    signal?.throwIfAborted();
    if (used + chunk.length > raw.length)
      throw new RangeError("Excess PNG decompressed data");
    raw.set(chunk, used);
    used += chunk.length;
  }
  if (used !== raw.length) throw new RangeError("Incomplete PNG scanlines");
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1),
      filter = raw[row];
    if (filter === undefined || filter > 4)
      throw new Error("Invalid PNG scanline filter");
    for (let x = 0; x < stride; x++) {
      const i = row + x + 1;
      const a = x >= channels ? (raw[i - channels] ?? 0) : 0;
      const b = y ? (raw[i - stride - 1] ?? 0) : 0;
      const c = y && x >= channels ? (raw[i - stride - 1 - channels] ?? 0) : 0;
      const predict =
        filter === 0
          ? 0
          : filter === 1
            ? a
            : filter === 2
              ? b
              : filter === 3
                ? (a + b) >>> 1
                : paeth(a, b, c);
      raw[i] = (raw[i] ?? 0) + predict;
    }
    const line = raw.subarray(row + 1, row + stride + 1);
    if (channels === 4) pixels.set(line, 4 * y * width);
    else
      for (let x = 0; x < width; x++) {
        const j = 4 * (y * width + x);
        pixels.set(line.subarray(3 * x, 3 * x + 3), j);
        pixels[j + 3] = 255;
      }
  }
  return new RasterImage(width, height, pixels);
}
