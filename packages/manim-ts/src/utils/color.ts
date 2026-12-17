import { pythonRandom, numpyRandom } from "./random.js";
import { listedPalettes, additionalPalettes } from "./colormaps.js";
import { COLORMAP_3B1B } from "../constants.js";
// manimlib/utils/color.py: object gradients use RMS; field maps use linear RGB.
import { type Vec3, add, mul } from "./math.js";
export function color_to_rgb(value: string): Vec3 {
  if (/^#[0-9a-f]{3}$/i.test(value))
    value = "#" + [...value.slice(1)].map((c) => c + c).join("");
  if (!/^#[\da-f]{6}$/i.test(value)) throw new TypeError("Expected #RRGGBB");
  const rgb = parseInt(value.slice(1), 16);
  return [(rgb >> 16) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255];
}
export function rgb_to_hex(rgb: Vec3) {
  return (
    "#" +
    rgb
      .map((c) =>
        Math.trunc(Math.max(0, Math.min(1, c)) * 255 + 0.5 - 5e-7)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
      .toUpperCase()
  );
}
export function rgb_gradient(colors: readonly Vec3[], fraction: number): Vec3 {
  const t = Math.max(0, Math.min(1, fraction)) * (colors.length - 1);
  const a = colors[Math.floor(t)],
    b = colors[Math.ceil(t)];
  if (!a || !b) throw new RangeError("Expected palette and finite sample");
  return add(mul(a, 1 - (t % 1)), mul(b, t % 1));
}
export const hex_to_rgb = color_to_rgb;
export function color_to_rgba(
  color: string,
  alpha = 1,
): readonly [number, number, number, number] {
  return [...color_to_rgb(color), alpha];
}
export function rgb_to_color(rgb: Vec3) {
  return rgb.every((v) => v >= -5e-7 && v <= 1 + 5e-7)
    ? rgb_to_hex(rgb)
    : "#FFFFFF";
}
export function rgba_to_color([r, g, b]: readonly [
  number,
  number,
  number,
  number,
]) {
  return rgb_to_color([r, g, b]);
}
export function invert_color(color: string) {
  const [r, g, b] = color_to_rgb(color);
  return rgb_to_color([1 - r, 1 - g, 1 - b]);
}
export function color_to_int_rgb(color: string) {
  return Uint8Array.from(color_to_rgb(color), (v) => 255 * v);
}
export function color_to_int_rgba(color: string, opacity = 1) {
  const a = Math.trunc(255 * opacity);
  if (!Number.isFinite(a) || a < 0 || a > 255)
    throw new RangeError("Invalid uint8 alpha");
  return new Uint8Array([...color_to_int_rgb(color), a]);
}
export function color_to_hex(color: string) {
  return rgb_to_hex(color_to_rgb(color));
}
export function hex_to_int(hex: string) {
  if (!/^#[0-9a-f]+$/i.test(hex)) throw new TypeError("Invalid hex");
  const value = parseInt(hex.slice(1), 16);
  if (!Number.isSafeInteger(value)) throw new RangeError("Unsafe integer");
  return value;
}
export function int_to_hex(value: number) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new RangeError("Invalid color integer");
  return "#" + value.toString(16).padStart(6, "0").toUpperCase();
}
function hsl([r, g, b]: Vec3): Vec3 {
  const min = Math.min(r, g, b),
    max = Math.max(r, g, b),
    delta = max - min,
    l = (min + max) / 2;
  if (delta === 0) return [0, 0, l];
  const h =
    max === r
      ? (g - b) / delta
      : max === g
        ? 2 + (b - r) / delta
        : 4 + (r - g) / delta;
  return [(h < 0 ? h + 6 : h) / 6, delta / (1 - Math.abs(2 * l - 1)), l];
}
function fromHsl([h, s, l]: Vec3): Vec3 {
  const a = s * Math.min(l, 1 - l);
  const channel = (offset: number) => {
    const k = (offset + 12 * h) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [channel(0), channel(8), channel(4)];
}
function square([r, g, b]: Vec3): Vec3 {
  return [r * r, g * g, b * b];
}
function root([r, g, b]: Vec3): Vec3 {
  return [Math.sqrt(r), Math.sqrt(g), Math.sqrt(b)];
}
export function interpolate_color(
  a: string,
  b: string,
  alpha: number,
  interp_by_hsl = false,
) {
  const convert = interp_by_hsl ? hsl : square;
  const mixed = add(
    mul(convert(color_to_rgb(a)), 1 - alpha),
    mul(convert(color_to_rgb(b)), alpha),
  );
  return rgb_to_color(interp_by_hsl ? fromHsl(mixed) : root(mixed));
}
export function interpolate_color_by_hsl(a: string, b: string, alpha: number) {
  return interpolate_color(a, b, alpha, true);
}
export function average_color(...colors: string[]) {
  if (!colors.length) throw new RangeError("Missing color samples");
  return rgb_to_color(
    root(
      mul(
        colors.reduce<Vec3>(
          (s, c) => add(s, square(color_to_rgb(c))),
          [0, 0, 0],
        ),
        1 / colors.length,
      ),
    ),
  );
}
export function random_color(random = numpyRandom) {
  return rgb_to_color([random(), random(), random()]);
}
type Interval = readonly [number, number];
export function random_bright_color(
  hue_range: Interval = [0, 1],
  saturation_range: Interval = [0.5, 0.8],
  luminance_range: Interval = [0.5, 1],
  random = pythonRandom,
) {
  const pick = ([lo, hi]: Interval) => lo + (hi - lo) * random();
  return rgb_to_color(
    fromHsl([pick(hue_range), pick(saturation_range), pick(luminance_range)]),
  );
}
export function color_gradient(
  reference_colors: readonly string[],
  length_of_output: number,
  interp_by_hsl = false,
) {
  if (!Number.isSafeInteger(length_of_output) || length_of_output < 0)
    throw new RangeError("Invalid gradient size");
  return Array.from({ length: length_of_output }, (_, i) => {
    const u =
      (reference_colors.length - 1) *
      (length_of_output === 1 ? 1 : i / (length_of_output - 1));
    const a = reference_colors[Math.floor(u)],
      b = reference_colors[Math.ceil(u)];
    if (!a || !b) throw new RangeError("Empty gradient palette");
    return interpolate_color(a, b, u % 1, interp_by_hsl);
  });
}

export type ColorMap = (
  values: readonly number[],
) => readonly (readonly [number, number, number, number])[];
export function get_colormap_from_colors(colors: readonly string[]): ColorMap {
  const palette = colors.map(color_to_rgb);
  return (values) => values.map((t) => [...rgb_gradient(palette, t), 1]);
}
function listed(name: string) {
  const palette = listedPalettes.get(name);
  if (!palette) throw new TypeError("Unsupported listed colormap: " + name);
  return palette;
}
const sampled = new Map<string, readonly Vec3[]>();
const registered = new Map<string, ColorMap>();
export function register_color_map(name: string, map: ColorMap, force = false) {
  if (
    !name ||
    name === "3b1b_colormap" ||
    listedPalettes.has(name.replace(/_r$/, "")) ||
    additionalPalettes.has(name.replace(/_r$/, "")) ||
    (!force && registered.has(name))
  )
    throw new Error("Invalid or reserved colormap name: " + name);
  registered.set(name, map);
}
export function unregister_color_map(name: string) {
  return registered.delete(name);
}
function colorTable(name: string) {
  const data = additionalPalettes.get(name);
  if (!data) return listed(name);
  const cached = sampled.get(name);
  if (cached) return cached;
  const values = data.split(",").map(Number);
  const rows: Vec3[] = [];
  for (let i = 0; i < values.length; i += 3)
    rows.push([values[i]!, values[i + 1]!, values[i + 2]!]);
  sampled.set(name, rows);
  return rows;
}
export function get_color_map(name: string): ColorMap {
  const custom = registered.get(name);
  if (custom) return custom;
  if (name === "3b1b_colormap") return get_colormap_from_colors(COLORMAP_3B1B);
  const reversed = name.endsWith("_r");
  const palette = colorTable(reversed ? name.slice(0, -2) : name);
  return (values) =>
    values.map((value): readonly [number, number, number, number] => {
      if (Number.isNaN(value)) return [0, 0, 0, 0];
      const i = Math.min(
        palette.length - 1,
        Math.max(0, Math.floor(value * palette.length)),
      );
      const rgb = palette[reversed ? palette.length - 1 - i : i];
      if (!rgb) throw new RangeError("Missing colormap sample");
      return [...rgb, 1];
    });
}
export function get_colormap_list(name = "viridis", n_colors = 9): Vec3[] {
  if (!Number.isSafeInteger(n_colors) || n_colors < 0 || n_colors > 1048576)
    throw new RangeError("Invalid palette size (0..1048576)");
  const palette =
    name === "3b1b_colormap" ? COLORMAP_3B1B.map(color_to_rgb) : listed(name);
  return Array.from({ length: n_colors }, (_, i) =>
    rgb_gradient(palette, i / Math.max(1, n_colors - 1)),
  );
}
