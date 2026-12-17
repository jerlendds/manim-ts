// Dependency-free TrueType outline reader for the KaTeX TTF files shipped by
// ratex-wasm. This module does not perform shaping or mathematical layout.
import type { PathCommand } from "ratex-wasm";

type Point = { x: number; y: number; on: boolean };
type Table = { offset: number; length: number };

const midpoint = (a: Point, b: Point): Point => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
  on: true,
});

function contourPath(points: readonly Point[], out: PathCommand[]) {
  if (!points.length) return;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  const start = first.on ? first : last.on ? last : midpoint(last, first);
  out.push({ type: "MoveTo", x: start.x, y: start.y });
  let pending: Point | undefined;
  const offset = first.on ? 1 : 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[(offset + i) % points.length]!;
    if (p.on) {
      if (pending) out.push({ type: "QuadTo", x1: pending.x, y1: pending.y, x: p.x, y: p.y });
      else if (p.x !== start.x || p.y !== start.y || i < points.length - 1)
        out.push({ type: "LineTo", x: p.x, y: p.y });
      pending = undefined;
    } else {
      if (pending) {
        const m = midpoint(pending, p);
        out.push({ type: "QuadTo", x1: pending.x, y1: pending.y, x: m.x, y: m.y });
      }
      pending = p;
    }
  }
  if (pending) out.push({ type: "QuadTo", x1: pending.x, y1: pending.y, x: start.x, y: start.y });
  out.push({ type: "Close" });
}

function transform(commands: readonly PathCommand[], a: number, b: number, c: number, d: number, x: number, y: number): PathCommand[] {
  const xy = (px: number, py: number) => ({ x: a * px + c * py + x, y: b * px + d * py + y });
  return commands.map((cmd): PathCommand => {
    switch (cmd.type) {
      case "MoveTo": case "LineTo": return { type: cmd.type, ...xy(cmd.x, cmd.y) };
      case "QuadTo": {
        const p = xy(cmd.x1, cmd.y1);
        return { type: "QuadTo", x1: p.x, y1: p.y, ...xy(cmd.x, cmd.y) };
      }
      case "CubicTo": {
        const p = xy(cmd.x1, cmd.y1), q = xy(cmd.x2, cmd.y2);
        return { type: "CubicTo", x1: p.x, y1: p.y, x2: q.x, y2: q.y, ...xy(cmd.x, cmd.y) };
      }
      case "Close": return cmd;
    }
  });
}

/** Extracts outline geometry in raw font units. Handles simple and composite glyf records. */
export class RatexTrueTypeFont {
  readonly unitsPerEm: number;
  private readonly view: DataView;
  private readonly tables = new Map<string, Table>();
  private readonly cmap: number;
  private readonly cmapFormat: 4 | 12;
  private readonly glyphCount: number;
  private readonly locaFormat: number;
  private readonly cache = new Map<number, readonly PathCommand[]>();

  constructor(bytes: ArrayBuffer | Uint8Array) {
    this.view = bytes instanceof Uint8Array
      ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new DataView(bytes);
    if (this.view.byteLength < 12) throw new RangeError("Truncated TrueType header");
    const count = this.u16(4);
    if (count > 128 || 12 + count * 16 > this.view.byteLength)
      throw new RangeError("Malformed TrueType table directory");
    for (let i = 0; i < count; i++) {
      const at = 12 + 16 * i;
      const tag = Array.from({ length: 4 }, (_, j) => String.fromCharCode(this.u8(at + j))).join("");
      const offset = this.u32(at + 8), length = this.u32(at + 12);
      if (offset > this.view.byteLength || length > this.view.byteLength - offset)
        throw new RangeError("Out-of-bounds TrueType table " + tag);
      this.tables.set(tag, { offset, length });
    }
    this.table("glyf"); this.table("loca");
    this.unitsPerEm = this.u16(this.table("head").offset + 18);
    this.locaFormat = this.i16(this.table("head").offset + 50);
    this.glyphCount = this.u16(this.table("maxp").offset + 4);
    if (!this.unitsPerEm || this.glyphCount > 65535 || (this.locaFormat !== 0 && this.locaFormat !== 1))
      throw new RangeError("Unsupported TrueType metrics");
    const cmap = this.table("cmap").offset;
    const numSubtables = this.u16(cmap + 2);
    if (numSubtables > 128) throw new RangeError("Excessive TrueType cmap tables");
    let selected: { offset: number; format: 4 | 12; score: number } | undefined;
    for (let i = 0; i < numSubtables; i++) {
      const record = cmap + 4 + i * 8;
      const platform = this.u16(record), encoding = this.u16(record + 2);
      const offset = cmap + this.u32(record + 4);
      const format = this.u16(offset);
      if (format !== 4 && format !== 12) continue;
      const score = (format === 12 ? 100 : 0) + (platform === 3 && encoding === 10 ? 20 : platform === 0 ? 10 : platform === 3 && encoding === 1 ? 5 : 0);
      if (!selected || score > selected.score) selected = { offset, format, score };
    }
    if (!selected) throw new RangeError("TrueType font lacks Unicode cmap format 4/12");
    this.cmap = selected.offset;
    this.cmapFormat = selected.format;
  }

  private checked(at: number, size: number) {
    if (!Number.isSafeInteger(at) || at < 0 || at + size > this.view.byteLength)
      throw new RangeError("Truncated TrueType font data");
  }
  private u8(at: number) { this.checked(at, 1); return this.view.getUint8(at); }
  private i8(at: number) { this.checked(at, 1); return this.view.getInt8(at); }
  private u16(at: number) { this.checked(at, 2); return this.view.getUint16(at, false); }
  private i16(at: number) { this.checked(at, 2); return this.view.getInt16(at, false); }
  private u32(at: number) { this.checked(at, 4); return this.view.getUint32(at, false); }
  private f2(at: number) { return this.i16(at) / 16384; }
  private table(name: string) {
    const table = this.tables.get(name);
    if (!table) throw new RangeError("Missing TrueType table: " + name);
    return table;
  }

  glyphIndex(codepoint: number): number {
    if (!Number.isInteger(codepoint) || codepoint < 0 || codepoint > 0x10ffff)
      throw new RangeError("Invalid Unicode codepoint");
    const at = this.cmap;
    if (this.cmapFormat === 12) {
      let lo = 0, hi = this.u32(at + 12);
      if (hi > 100000) throw new RangeError("Excessive TrueType cmap groups");
      while (lo < hi) {
        const mid = (lo + hi) >>> 1, group = at + 16 + mid * 12;
        const first = this.u32(group), last = this.u32(group + 4);
        if (codepoint < first) hi = mid;
        else if (codepoint > last) lo = mid + 1;
        else return this.u32(group + 8) + codepoint - first;
      }
      return 0;
    }
    if (codepoint > 0xffff) return 0;
    const segments = this.u16(at + 6) / 2;
    if (segments > 8192) throw new RangeError("Excessive TrueType cmap segments");
    const end = at + 14, start = end + 2 * segments + 2;
    const delta = start + 2 * segments, range = delta + 2 * segments;
    for (let i = 0; i < segments; i++) {
      if (codepoint > this.u16(end + i * 2)) continue;
      if (codepoint < this.u16(start + i * 2)) return 0;
      const adjust = this.i16(delta + i * 2), ro = this.u16(range + i * 2);
      if (!ro) return (codepoint + adjust) & 0xffff;
      const index = this.u16(range + 2 * i + ro + 2 * (codepoint - this.u16(start + 2 * i)));
      return index ? (index + adjust) & 0xffff : 0;
    }
    return 0;
  }

  glyph(codepoint: number): readonly PathCommand[] {
    const existing = this.cache.get(codepoint);
    if (existing) return existing;
    const index = this.glyphIndex(codepoint);
    if (!index || index >= this.glyphCount)
      throw new RangeError("Glyph absent from TrueType cmap: U+" + codepoint.toString(16));
    const outline = this.outline(index, 0);
    this.cache.set(codepoint, outline);
    return outline;
  }

  private outline(index: number, depth: number): PathCommand[] {
    if (depth > 12) throw new RangeError("TrueType compound glyph recursion limit");
    const loca = this.table("loca"), glyf = this.table("glyf");
    const where = (i: number) => this.locaFormat === 0
      ? this.u16(loca.offset + 2 * i) * 2
      : this.u32(loca.offset + 4 * i);
    if (index >= this.glyphCount) throw new RangeError("Invalid TrueType glyph index");
    const start = where(index), end = where(index + 1);
    if (end < start || end > glyf.length) throw new RangeError("Malformed TrueType glyph offsets");
    if (end === start) return [];
    const at = glyf.offset + start;
    const contours = this.i16(at);
    let p = at + 10;
    if (contours < 0) {
      const result: PathCommand[] = [];
      let flags: number;
      let components = 0;
      do {
        if (++components > 128) throw new RangeError("Excessive TrueType compound components");
        flags = this.u16(p);
        const id = this.u16(p + 2);
        p += 4;
        const words = !!(flags & 1), xy = !!(flags & 2);
        const dx = words ? this.i16(p) : this.i8(p);
        const dy = words ? this.i16(p + 2) : this.i8(p + 1);
        p += words ? 4 : 2;
        if (!xy) throw new RangeError("TrueType point-anchored composite unsupported");
        let a = 1, b = 0, c = 0, d = 1;
        if (flags & 8) { a = d = this.f2(p); p += 2; }
        else if (flags & 64) { a = this.f2(p); d = this.f2(p + 2); p += 4; }
        else if (flags & 128) {
          a = this.f2(p); c = this.f2(p + 2); b = this.f2(p + 4); d = this.f2(p + 6); p += 8;
        }
        result.push(...transform(this.outline(id, depth + 1), a, b, c, d, dx, dy));
      } while (flags & 32);
      return result;
    }
    if (contours > 1024) throw new RangeError("Excessive TrueType contours");
    if (!contours) return [];
    const ends: number[] = [];
    for (let i = 0; i < contours; i++) { ends.push(this.u16(p)); p += 2; }
    const count = ends[ends.length - 1]! + 1;
    if (count > 32768) throw new RangeError("Excessive TrueType outline points");
    p += 2 + this.u16(p); // instruction bytes
    const flags: number[] = [];
    while (flags.length < count) {
      const f = this.u8(p++);
      const repetitions = f & 8 ? this.u8(p++) + 1 : 1;
      if (flags.length + repetitions > count) throw new RangeError("Invalid TrueType flag repeat");
      for (let i = 0; i < repetitions; i++) flags.push(f);
    }
    const xs: number[] = [], ys: number[] = [];
    let x = 0, y = 0;
    for (const f of flags) {
      if (f & 2) { const v = this.u8(p++); x += f & 16 ? v : -v; }
      else if (!(f & 16)) { x += this.i16(p); p += 2; }
      xs.push(x);
    }
    for (const f of flags) {
      if (f & 4) { const v = this.u8(p++); y += f & 32 ? v : -v; }
      else if (!(f & 32)) { y += this.i16(p); p += 2; }
      ys.push(y);
    }
    if (p > glyf.offset + end) throw new RangeError("Truncated TrueType glyph record");
    const result: PathCommand[] = [];
    let from = 0;
    for (const to of ends) {
      const points = Array.from({ length: to - from + 1 }, (_, i): Point => {
        const j = from + i;
        return { x: xs[j]!, y: ys[j]!, on: !!(flags[j]! & 1) };
      });
      contourPath(points, result);
      from = to + 1;
    }
    return result;
  }
}
