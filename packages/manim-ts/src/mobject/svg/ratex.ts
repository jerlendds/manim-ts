/** RaTeX WASM layout to editable manim-ts vector objects. No DOM or SVG. */
import { initRatex, renderLatexToDisplayList, type DisplayList, type DisplayItem, type PathCommand } from "ratex-wasm";
import { defaults } from "../../defaults.js";
import type { Vec3 } from "../../utils/math.js";
import { VMobject, VGroup } from "../types/vector.js";
import { RatexTrueTypeFont } from "./ratex-font.js";

export { RatexTrueTypeFont } from "./ratex-font.js";
export type { DisplayList as RatexDisplayList, DisplayItem as RatexDisplayItem } from "ratex-wasm";
export type RatexFontLoader = (fontId: string) => Promise<ArrayBuffer | Uint8Array>;

/** Item indices identify drawing operations, not semantic subexpressions. */
export interface RatexItemGeometry {
  readonly itemIndex: number;
  readonly item: DisplayItem;
  readonly object: VMobject | null;
  readonly sourceRange: null;
}
export interface RatexGeometryOptions {
  font_size?: number;
  em_scale?: number;
  unknown_items?: "error" | "skip";
}
export interface RatexRenderOptions extends RatexGeometryOptions {
  displayMode?: boolean;
  color?: string;
}

/** Loads each font variant once, only when actually requested by a formula. */
export class RatexFonts {
  private readonly loaded = new Map<string, RatexTrueTypeFont>();
  private readonly pending = new Map<string, Promise<RatexTrueTypeFont>>();
  constructor(readonly loader: RatexFontLoader) {}
  private load(id: string): Promise<RatexTrueTypeFont> {
    const existing = this.loaded.get(id);
    if (existing) return Promise.resolve(existing);
    const pending = this.pending.get(id);
    if (pending) return pending;
    const task = Promise.resolve().then(() => this.loader(id)).then((bytes) => {
      const font = new RatexTrueTypeFont(bytes);
      this.loaded.set(id, font);
      return font;
    });
    this.pending.set(id, task);
    void task.then(() => this.pending.delete(id), () => this.pending.delete(id));
    return task;
  }
  async ensure(ids: Iterable<string>, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    await Promise.all([...new Set(ids)].map((id) => this.load(id)));
    signal?.throwIfAborted();
  }
  get(id: string): RatexTrueTypeFont {
    const font = this.loaded.get(id);
    if (!font) throw new Error("RaTeX font not initialized: " + id);
    return font;
  }
}

type Glyph = Extract<DisplayItem, { type: "GlyphPath" }>;
type Rule = Extract<DisplayItem, { type: "Line" }>;
type Rect = Extract<DisplayItem, { type: "Rect" }>;
type Path = Extract<DisplayItem, { type: "Path" }>;
type Colored = Glyph | Rule | Rect | Path;
function finite(x: number): number {
  if (!Number.isFinite(x)) throw new RangeError("Invalid RaTeX coordinate");
  return x;
}
function paint(item: Colored): readonly [string, number] {
  const c = item.color;
  const channels = [c.r, c.g, c.b, c.a];
  if (channels.some((n) => !Number.isFinite(n) || n < 0 || n > 1))
    throw new RangeError("Invalid RaTeX RGBA");
  return ["#" + channels.slice(0, 3).map((x) => Math.round(x * 255).toString(16).padStart(2, "0")).join(""), c.a];
}
function filled(shape: VMobject, item: Colored): VMobject {
  const [hex, alpha] = paint(item);
  shape.set_fill(hex, alpha, 0, undefined, false);
  shape.set_stroke(undefined, 0, 0, undefined, undefined, false);
  return shape;
}
function path(commands: readonly PathCommand[], at: (x: number, y: number) => Vec3): VMobject {
  const shape = new VMobject();
  let started = false;
  for (const cmd of commands) {
    switch (cmd.type) {
      case "MoveTo": shape.start_new_path(at(cmd.x, cmd.y)); started = true; break;
      case "LineTo":
        if (!started) throw new RangeError("RaTeX path without MoveTo");
        shape.add_line_to(at(cmd.x, cmd.y)); break;
      case "QuadTo":
        if (!started) throw new RangeError("RaTeX path without MoveTo");
        shape.add_quadratic_bezier_curve_to(at(cmd.x1, cmd.y1), at(cmd.x, cmd.y)); break;
      case "CubicTo":
        if (!started) throw new RangeError("RaTeX path without MoveTo");
        shape.add_cubic_bezier_curve_to(at(cmd.x1, cmd.y1), at(cmd.x2, cmd.y2), at(cmd.x, cmd.y)); break;
      case "Close":
        if (!started) throw new RangeError("RaTeX path without MoveTo");
        shape.close_path(); break;
    }
  }
  return shape;
}
function box(x: number, y: number, width: number, height: number, at: (x: number, y: number) => Vec3) {
  const shape = new VMobject();
  shape.set_points_as_corners([at(x, y), at(x + width, y), at(x + width, y + height), at(x, y + height), at(x, y)]);
  return shape;
}

/** Geometry is centered on its reported layout box; y points upward. */
export class RatexMath extends VGroup {
  readonly tex_string: string;
  readonly display_list: DisplayList;
  readonly item_geometry: readonly RatexItemGeometry[];
  readonly metrics: Readonly<{ width: number; height: number; depth: number }>;
  readonly em_scale: number;
  readonly font_size: number;

  /** Remap provenance to copied geometry. Never retain references to source glyphs. */
  override copy(deep = false): this {
    const cloned = super.copy(deep);
    const sourceFamily = this.get_family();
    const copyFamily = cloned.get_family();
    const replacements = new Map(sourceFamily.map((m, i) => [m, copyFamily[i]!] as const));
    Object.defineProperty(cloned, "item_geometry", {
      value: Object.freeze(this.item_geometry.map((record) => Object.freeze({
        ...record,
        object: record.object === null ? null : replacements.get(record.object) ?? null,
      }))),
      writable: true,
      enumerable: true,
      configurable: true,
    });
    return cloned;
  }

  constructor(source: string, list: DisplayList, fonts: RatexFonts, options: RatexGeometryOptions = {}) {
    super();
    const font_size = options.font_size ?? 48;
    const em_scale = options.em_scale ?? font_size / defaults().tex.font_size_for_unit_height;
    if (!Number.isFinite(font_size) || font_size <= 0 || !Number.isFinite(em_scale) || em_scale <= 0)
      throw new RangeError("Invalid RaTeX scale");
    if (![list.width, list.height, list.depth].every((n) => Number.isFinite(n) && n >= 0) || !Array.isArray(list.items) || list.items.length > 16384)
      throw new RangeError("Invalid RaTeX display list dimensions or budget");
    const total = list.height + list.depth;
    const at = (x: number, y: number): Vec3 => [finite((x - list.width / 2) * em_scale), finite((total / 2 - y) * em_scale), 0];
    const records: RatexItemGeometry[] = [];
    for (const [itemIndex, item] of list.items.entries()) {
      let object: VMobject | null = null;
      switch (item.type) {
        case "GlyphPath": {
          const g = item as Glyph;
          const font = fonts.get(g.font);
          object = filled(path(font.glyph(g.char_code), (x, y) => at(g.x + g.scale * x / font.unitsPerEm, g.y - g.scale * y / font.unitsPerEm)), g);
          break;
        }
        case "Rect": {
          const r = item as Rect;
          if (r.width < 0 || r.height < 0) throw new RangeError("Negative RaTeX rectangle");
          object = filled(box(r.x, r.y, r.width, r.height, at), r);
          break;
        }
        case "Line": {
          const line = item as Rule;
          if (line.width < 0 || line.thickness < 0) throw new RangeError("Negative RaTeX rule");
          if (!line.dashed) object = filled(box(line.x, line.y - line.thickness / 2, line.width, line.thickness, at), line);
          else {
            object = new VMobject();
            const dash = Math.max(0.00001, line.thickness * 3);
            const count = Math.ceil(line.width / (dash * 2));
            if (count > 4096) throw new RangeError("RaTeX dash budget exceeded");
            for (let i = 0; i < count; i++) {
              const x = line.x + i * dash * 2;
              object.add(filled(box(x, line.y - line.thickness / 2, Math.min(dash, line.x + line.width - x), line.thickness, at), line));
            }
          }
          break;
        }
        case "Path": {
          const p = item as Path;
          object = path(p.commands, (x, y) => at(p.x + x, p.y + y));
          if (p.fill) filled(object, p);
          else {
            const [hex, alpha] = paint(p);
            object.set_fill(undefined, 0, 0, undefined, false);
            object.set_stroke(hex, 0.04 * em_scale, alpha, undefined, undefined, false);
            object.set_stroke_width_in_scene_units(true);
          }
          break;
        }
        default:
          if ((options.unknown_items ?? "error") === "error")
            throw new TypeError("Unsupported RaTeX display item: " + item.type);
      }
      if (object?.has_points() || (object && object.submobjects.length > 0)) this.add(object);
      records.push(Object.freeze({ itemIndex, item, object, sourceRange: null }));
    }
    this.tex_string = source;
    this.display_list = list;
    this.item_geometry = Object.freeze(records);
    this.metrics = Object.freeze({ width: list.width, height: list.height, depth: list.depth });
    this.em_scale = em_scale;
    this.font_size = font_size;
  }
}

/** Typeset once; animate the resulting cached vector paths per frame. */
export class RatexEngine {
  readonly fonts: RatexFonts;
  constructor(fontLoader: RatexFontLoader, private readonly initialize: () => Promise<void> = initRatex) {
    this.fonts = new RatexFonts(fontLoader);
  }
  async create(source: string, options: RatexRenderOptions = {}, signal?: AbortSignal): Promise<RatexMath> {
    signal?.throwIfAborted();
    if (typeof source !== "string" || source.length > 32768) throw new RangeError("RaTeX input budget exceeded");
    await this.initialize();
    signal?.throwIfAborted();
    const list = renderLatexToDisplayList(source, { displayMode: options.displayMode ?? true, color: options.color ?? "#FFFFFF" });
    await this.fonts.ensure(list.items.flatMap((item) => item.type === "GlyphPath" ? [(item as Glyph).font] : []), signal);
    signal?.throwIfAborted();
    return new RatexMath(source, list, this.fonts, options);
  }
}
