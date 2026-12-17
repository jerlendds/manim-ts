import {
  type Vec3,
  LEFT,
  RIGHT,
  DOWN,
  UP,
  mul,
  interpolate,
} from "../utils/math.js";
import { Text, type TextOutlineProvider, type TextStyle } from "./svg/text.js";
import type { Tex } from "./svg/tex.js";
import { VMobject } from "./types/vector.js";
import type { Mobject } from "./mobject.js";

export type DecimalValue = number | Readonly<{ real: number; imag: number }>;
function components(value: DecimalValue) {
  return typeof value === "number" ? { real: value, imag: 0 } : value;
}
export function combine(
  a: DecimalValue,
  b: DecimalValue,
  f: (x: number, y: number) => number,
): DecimalValue {
  if (typeof a === "number" && typeof b === "number") return f(a, b);
  const p = components(a),
    q = components(b);
  return { real: f(p.real, q.real), imag: f(p.imag, q.imag) };
}
export interface DecimalFormat {
  hide_zero_components_on_complex?: boolean;
  num_decimal_places?: number;
  min_total_width?: number | null;
  include_sign?: boolean;
  group_with_commas?: boolean;
}
export interface DecimalOptions extends DecimalFormat {
  color?: string;
  stroke_width?: number;
  fill_opacity?: number;
  fill_border_width?: number;
  edge_to_fix?: Vec3;
  font_size?: number;
  digit_buff_per_font_unit?: number;
  show_ellipsis?: boolean;
  unit?: string | null;
}
type Glyph = Text | Tex;
export type DecimalGlyphs = ReadonlyMap<string, Glyph>;
// Preserve the spelling of the Python helper for source compatibility.
export function char_to_cahced_mob(key: string, glyphs: DecimalGlyphs) {
  const glyph = glyphs.get(key);
  if (!glyph) throw new Error("Missing decimal glyph: " + key);
  return glyph;
}
export async function prepareDecimalGlyphs(
  provider: TextOutlineProvider,
  style: TextStyle = {},
  extras: readonly string[] = [],
  signal?: AbortSignal,
): Promise<DecimalGlyphs> {
  const result = new Map<string, Glyph>();
  for (const key of new Set([..."0123456789–+.,", ...extras])) {
    if (key.includes("\\") || key === "i")
      throw new TypeError("Supply a Tex template for " + key);
    result.set(key, await Text.create(key, provider, style, signal));
  }
  return result;
}
function evenRound(x: number) {
  const floor = Math.floor(x);
  return x - floor === 0.5 && floor % 2 === 0 ? floor : Math.round(x);
}
// Round the exact rational represented by a positive binary64, not x * 10^d.
// The latter is used separately below for the upstream np.round sign check.
function digits(x: number, d: number) {
  if (!d) return BigInt(Math.trunc(x)).toString();
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  const bits = view.getBigUint64(0),
    exp = Number(bits >> 52n);
  const fraction = bits & ((1n << 52n) - 1n);
  const m = exp ? fraction + (1n << 52n) : fraction;
  const shift = Math.max(1, exp) - 1075;
  const numerator = (m * 10n ** BigInt(d)) << BigInt(Math.max(0, shift));
  const denominator = 1n << BigInt(Math.max(0, -shift));
  const q = numerator / denominator,
    r = 2n * (numerator % denominator);
  return (q + BigInt(r > denominator || (r === denominator && q % 2n === 1n)))
    .toString()
    .padStart(d + 1, "0");
}
function formatConfig({
  num_decimal_places = 2,
  min_total_width = 0,
  include_sign = false,
  group_with_commas = true,
  hide_zero_components_on_complex = true,
  ...extra
}: DecimalFormat) {
  if (Object.keys(extra).length)
    throw new TypeError("Unsupported decimal format option");
  const width = min_total_width ?? 0;
  if (
    !Number.isInteger(width) ||
    width < 0 ||
    width > 1024 ||
    !Number.isInteger(num_decimal_places) ||
    num_decimal_places < 0 ||
    num_decimal_places > 100
  )
    throw new RangeError("Decimal precision or width outside budget");
  return {
    num_decimal_places,
    min_total_width: width,
    include_sign,
    group_with_commas,
    hide_zero_components_on_complex,
  };
}
export function formatDecimal(
  value: DecimalValue,
  options: DecimalFormat = {},
) {
  const config = formatConfig(options);
  if (typeof value === "number") return renderScalar(value, config, true);
  const { real, imag } = value;
  if (config.hide_zero_components_on_complex) {
    if (imag === 0) return renderScalar(real, config, true);
    if (real === 0) return renderScalar(imag, config, true) + "i";
  }
  const d = config.num_decimal_places;
  if (!d)
    throw new RangeError(
      "Python integer format cannot format complex float components",
    );
  const roundedZero =
    evenRound(real * 10 ** d) === 0 && evenRound(imag * 10 ** d) === 0;
  return (
    renderScalar(real, config, roundedZero) +
    renderScalar(imag, { ...config, include_sign: true }, false) +
    "i"
  );
}
function renderScalar(
  value: number,
  options: ReturnType<typeof formatConfig>,
  normalizeZero: boolean,
) {
  if (!Number.isFinite(value)) throw new RangeError("Finite decimal required");
  const {
    num_decimal_places: d,
    min_total_width: width,
    group_with_commas: commas,
    include_sign: plus,
  } = options;
  const text = digits(Math.abs(value), d);
  const suffix = d ? "." + text.slice(-d) : "";
  let whole = d ? text.slice(0, -d) : text;
  const negative = d
    ? value < 0 || Object.is(value, -0)
    : Math.trunc(value) < 0;
  let sign = negative ? "–" : plus ? "+" : "";
  while (
    whole.length +
      suffix.length +
      sign.length +
      (commas ? Math.floor((whole.length - 1) / 3) : 0) <
    width
  )
    whole = "0" + whole;
  if (commas) whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (normalizeZero && negative && evenRound(value * 10 ** d) === 0)
    sign = plus ? "+" : "";
  return sign + whole + suffix;
}
export class DecimalNumber extends VMobject {
  number: DecimalValue = 0;
  num_string = "";
  font_size: number;
  readonly edge_to_fix: Vec3;
  readonly format: ReturnType<typeof formatConfig>;
  readonly digit_buff_per_font_unit: number;
  readonly show_ellipsis: boolean;
  readonly unit: string | null;
  constructor(
    value: DecimalValue,
    private readonly glyphs: DecimalGlyphs,
    options: DecimalOptions = {},
  ) {
    const {
      font_size = 48,
      edge_to_fix = LEFT,
      digit_buff_per_font_unit = 0.001,
      unit = null,
      show_ellipsis = false,
      color = "#FFFFFF",
      fill_border_width = 0.5,
      stroke_width = 0,
      fill_opacity = 1,
      num_decimal_places,
      min_total_width,
      include_sign,
      group_with_commas,
      hide_zero_components_on_complex,
      ...rest
    } = options;
    if (Object.keys(rest).length)
      throw new TypeError("Unsupported DecimalNumber option");
    if (
      !Number.isFinite(font_size) ||
      font_size <= 0 ||
      !Number.isFinite(digit_buff_per_font_unit)
    )
      throw new RangeError("Invalid decimal layout");
    super({ color, fill_border_width, stroke_width, fill_opacity });
    this.format = formatConfig({
      num_decimal_places,
      min_total_width,
      include_sign,
      group_with_commas,
      hide_zero_components_on_complex,
    });
    this.font_size = font_size;
    this.edge_to_fix = edge_to_fix;
    this.digit_buff_per_font_unit = digit_buff_per_font_unit;
    this.unit = unit;
    this.show_ellipsis = show_ellipsis;
    this.set_submobjects_from_number(value);
    this.draw_fills_together_if_disjoint();
    this.set_fill(color, fill_opacity, fill_border_width).set_stroke(
      color,
      stroke_width,
    );
  }
  get_formatter(options: DecimalFormat = {}) {
    const {
      num_decimal_places: d,
      min_total_width: w,
      include_sign,
      group_with_commas,
    } = formatConfig({ ...this.format, ...options });
    return (
      "{:" +
      (include_sign ? "+" : "") +
      (w ? "0" + w : "") +
      (group_with_commas ? "," : "") +
      (d ? "." + d + "f" : "d") +
      "}"
    );
  }
  get_complex_formatter() {
    return (
      this.get_formatter().replace("{:", "{0.real:") +
      this.get_formatter({ include_sign: true }).replace("{:", "{0.imag:") +
      "i"
    );
  }
  get_num_string(value: DecimalValue) {
    return formatDecimal(value, this.format);
  }
  get_font_size() {
    return this.font_size;
  }
  get_value() {
    return this.number;
  }
  get_tex() {
    return this.num_string;
  }
  char_to_mob(key: string) {
    return char_to_cahced_mob(key, this.glyphs);
  }
  set_submobjects_from_number(value: DecimalValue) {
    const text = this.get_num_string(value);
    const templates = Array.from(text, (c) => this.char_to_mob(c));
    if (this.show_ellipsis) {
      const dots = this.char_to_mob("...").copy(),
        first = dots.submobjects[0];
      if (!first) throw new RangeError("Empty ellipsis");
      dots.arrange(RIGHT, true, 2 * first.get_width());
      templates.push(dots);
    }
    if (this.unit !== null) templates.push(this.char_to_mob(this.unit));
    const reuse = this.submobjects.length === templates.length;
    const parts = templates.map((t, i) => {
      const current = this.submobjects[i];
      const glyph =
        reuse && current instanceof VMobject ? current.become(t) : t.copy();
      return glyph.scale(this.get_font_size() / t.font_size);
    });
    this.number =
      typeof value === "number" ? value : Object.freeze({ ...value });
    this.num_string = text;
    if (!reuse) this.clear().add(...parts);
    this.arrange(
      RIGHT,
      true,
      this.digit_buff_per_font_unit * this.get_font_size(),
      DOWN,
    );
    parts.forEach((g, i) => {
      const next = parts[i + 1];
      if (text[i] === "–" && next && i + 1 < text.length)
        g.align_to(next, UP).shift(mul(DOWN, next.get_height() / 2));
      else if (text[i] === ",") g.shift(mul(DOWN, g.get_height() / 2));
    });
    if (this.unit?.startsWith("^")) parts.at(-1)?.align_to(this, UP);
  }
  set_value(value: DecimalValue) {
    const anchor = this.get_edge_center(this.edge_to_fix);
    const first = this.family_members_with_points()[0];
    if (!(first instanceof VMobject))
      throw new Error("DecimalNumber needs a visible glyph");
    const fill = first.get_fill_color(),
      alpha = first.get_fill_opacity(),
      stroke = first.get_stroke_color(),
      width = first.get_stroke_width(),
      opacity = first.get_stroke_opacity();
    this.set_submobjects_from_number(value);
    this.draw_fills_together_if_disjoint();
    this.move_to(anchor, this.edge_to_fix);
    return this.set_fill(fill, alpha, this.fill_border_width).set_stroke(
      stroke,
      width,
      opacity,
    );
  }
  increment_value(delta: DecimalValue = 1) {
    return this.set_value(combine(this.get_value(), delta, (x, y) => x + y));
  }
  override scale(factor: number, about?: Vec3) {
    super.scale(factor, about);
    this.font_size *= factor;
    return this;
  }
  override interpolate(
    a: Mobject,
    b: Mobject,
    t: number,
    path_func?: import("../utils/math.js").PathFunction,
  ) {
    super.interpolate(a, b, t, path_func);
    if (a instanceof DecimalNumber && b instanceof DecimalNumber)
      this.font_size = interpolate(a.font_size, b.font_size, t);
    return this;
  }
}
export class Integer extends DecimalNumber {
  constructor(
    value: number,
    glyphs: DecimalGlyphs,
    options: DecimalOptions = {},
  ) {
    super(value, glyphs, { num_decimal_places: 0, ...options });
  }
  override get_value() {
    if (typeof this.number !== "number")
      throw new TypeError("Cannot convert complex to integer");
    return evenRound(this.number) || 0;
  }
}
