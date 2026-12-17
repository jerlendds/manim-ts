import {
  COMMON_UNIFORMS,
  uniform_block_dtype,
  type Uniforms,
} from "../renderer/shader-source.js";
import { record_dtype } from "../utils/structured-array.js";
// manimlib/mobject/fractals.py (3Blue1Brown, MIT)
import {
  Mobject,
  AnimationBuilder,
  type ComplexValue,
  type RenderOptions,
} from "./mobject.js";
import type { ComplexPlane } from "./planes.js";
import { UL, DL, UR, DR, type Vec3, interpolate } from "../utils/math.js";
import { color_to_rgba } from "../utils/color.js";

export const N_MANDELBROT_COLORS = 9;
export const MANDELBROT_COLORS = Object.freeze([
  "#00065c",
  "#061e7e",
  "#0c37a0",
  "#205abc",
  "#4287d3",
  "#D9EDE4",
  "#F0F9E4",
  "#BA9F6A",
  "#573706",
]);
export const NEWTON_ROOT_COLORS = Object.freeze([
  "#440154",
  "#3b528b",
  "#21908c",
  "#5dc963",
  "#29abca",
]);
export const MAX_DEGREE = NEWTON_ROOT_COLORS.length;
type Z = ComplexValue;
export type ComplexInput = number | Z;
type Row = readonly [number, number, number, number];
function at<T>(a: ArrayLike<T>, i: number): T {
  const value = a[i];
  if (value === undefined)
    throw new RangeError("Missing fractal component " + i);
  return value;
}
function z(real: number, imag = 0): Z {
  return { real, imag };
}
function complex(value: ComplexInput) {
  const c = typeof value === "number" ? z(value) : value;
  if (!Number.isFinite(c.real) || !Number.isFinite(c.imag))
    throw new RangeError("Expected finite complex value");
  return z(c.real, c.imag);
}
function plus(a: Z, b: Z) {
  return z(a.real + b.real, a.imag + b.imag);
}
function minus(a: Z, b: Z) {
  return z(a.real - b.real, a.imag - b.imag);
}
function times(a: Z, b: Z) {
  return z(
    a.real * b.real - a.imag * b.imag,
    a.imag * b.real + a.real * b.imag,
  );
}
function abs(a: Z) {
  return Math.hypot(a.real, a.imag);
}
function div(a: Z, b: Z) {
  const scale = Math.max(Math.abs(b.real), Math.abs(b.imag));
  if (!scale) throw new RangeError("Singular complex division");
  const x = b.real / scale,
    y = b.imag / scale,
    d = x * x + y * y;
  return z(
    ((a.real / scale) * x + (a.imag / scale) * y) / d,
    ((a.imag / scale) * x - (a.real / scale) * y) / d,
  );
}
export function roots_to_coefficients(roots: Iterable<ComplexInput>): Z[] {
  let coefficients = [z(1)];
  for (const value of roots) {
    if (coefficients.length > 128)
      throw new RangeError("Polynomial degree exceeds 128");
    const root = complex(value);
    const next = coefficients.map((a, i) =>
      minus(coefficients[i - 1] ?? z(0), times(root, a)),
    );
    next.push(z(1));
    coefficients = next;
  }
  return coefficients;
}
// Simultaneous Aberth corrections on a monic polynomial. Unlike LAPACK,
// this does not prescribe the ordering of equal-modulus roots.
export function coefficients_to_roots(values: Iterable<ComplexInput>): Z[] {
  const a = Array.from(values, complex);
  while (a.length && abs(at(a, a.length - 1)) === 0) a.pop();
  if (a.length < 2) return [];
  const zeros: Z[] = [];
  while (abs(at(a, 0)) === 0) {
    zeros.push(z(0));
    a.shift();
  }
  const n = a.length - 1;
  if (n === 0) return zeros;
  if (n > 128) throw new RangeError("Root solver degree exceeds 128");
  const monic = a.map((v) => div(v, at(a, n)));
  const radius =
    2 * Math.max(...monic.slice(0, -1).map((c, i) => abs(c) ** (1 / (n - i))));
  let roots = Array.from({ length: n }, (_, i) => {
    const theta = ((i + 0.375) * 2 * Math.PI) / n;
    return z(radius * Math.cos(theta), radius * Math.sin(theta));
  });
  for (let iteration = 0; iteration < 256; iteration++) {
    let done = true;
    roots = roots.map((x, i) => {
      let p = z(1),
        dp = z(0),
        bound = 1;
      for (let j = n - 1; j >= 0; j--) {
        dp = plus(times(dp, x), p);
        p = plus(times(p, x), at(monic, j));
        bound = bound * abs(x) + abs(at(monic, j));
      }
      if (!Number.isFinite(bound) || !Number.isFinite(abs(p)))
        throw new RangeError("Polynomial overflow");
      if (abs(p) <= 16 * Number.EPSILON * bound) return x;
      done = false;
      let interaction = z(0);
      roots.forEach((y, j) => {
        if (i !== j) interaction = plus(interaction, div(z(1), minus(x, y)));
      });
      return minus(x, div(p, minus(dp, times(p, interaction))));
    });
    if (done) return roots.concat(zeros);
  }
  throw new RangeError("Polynomial roots did not converge");
}
export function as_complex_pairs(
  values: Iterable<ComplexInput>,
  length: number,
): Row[] {
  const numbers = Array.from(values, complex);
  return Array.from({ length }, (_, i) => [
    numbers[i]?.real ?? 0,
    numbers[i]?.imag ?? 0,
    0,
    0,
  ]);
}
export function as_color_rows(
  colors: readonly string[],
  length: number,
  opacity = 1,
): Row[] {
  return Array.from({ length }, (_, i) =>
    color_to_rgba(colors[i] ?? colors.at(-1) ?? "#000000", opacity),
  );
}
// Four floats per row. 0..3 projected corners, 4..7 plane coordinates,
// 8..10 lighting, 11..14 iteration parameters, 15..20 coefs, 21..25 roots,
// 26..34 colors, 35..38 per-corner clip distances. One snapshot per draw, independent of subsequent mutation.
export const FRACTAL_FLOATS = 39 * 4;
// Largest finite f32 iteration bound that fits the shaders' signed i32 loop.
export const MAX_FRACTAL_STEPS = 2 ** 31 - 128;
export interface FractalCommand {
  kind: "fractal";
  depth_test: boolean;
  data: Float32Array<ArrayBuffer>;
}
export function validateFractal(data: Float32Array) {
  if (
    !(data instanceof Float32Array) ||
    data.length !== FRACTAL_FLOATS ||
    !data.every(Number.isFinite) ||
    at(data, 44) > MAX_FRACTAL_STEPS ||
    at(data, 44) < -(2 ** 31) ||
    at(data, 52) < 0 ||
    at(data, 52) > 5
  )
    throw new RangeError("Invalid fractal uniform block");
}
export class FractalBuilder extends AnimationBuilder {
  private get fractal() {
    if (!(this.target instanceof PlaneFractal))
      throw new TypeError("Missing fractal target");
    return this.target;
  }
  set_n_steps(n: number) {
    return this.invoke(this.fractal.set_n_steps, n);
  }
  set_scale_factor(scale: number) {
    return this.invoke(this.fractal.set_scale_factor, scale);
  }
  set_offset(offset: Vec3) {
    return this.invoke(this.fractal.set_offset, offset);
  }
  set_parameter(value: ComplexInput) {
    if (!(this.target instanceof MandelbrotFractal))
      throw new TypeError("Expected Mandelbrot or Julia fractal");
    return this.invoke(this.target.set_parameter, value);
  }
  set_c(value: ComplexInput) {
    if (!(this.target instanceof JuliaFractal))
      throw new TypeError("Expected Julia fractal");
    return this.invoke(this.target.set_c, value);
  }
  private get newton() {
    if (!(this.target instanceof NewtonFractal))
      throw new TypeError("Expected Newton fractal");
    return this.target;
  }
  set_roots(values: readonly ComplexInput[], reset = true) {
    return this.invoke(this.newton.set_roots, values, reset);
  }
  set_fixed_roots(values: readonly ComplexInput[]) {
    if (!(this.target instanceof MetaNewtonFractal))
      throw new TypeError("Expected MetaNewton fractal");
    return this.invoke(this.target.set_fixed_roots, values);
  }
  set_coefs(values: readonly ComplexInput[], reset = true) {
    return this.invoke(this.newton.set_coefs, values, reset);
  }
  set_julia_highlight(value: number) {
    return this.invoke(this.newton.set_julia_highlight, value);
  }
  set_saturation_factor(value: number) {
    return this.invoke(this.newton.set_saturation_factor, value);
  }
  set_colors(colors: readonly string[]) {
    return this.invoke(this.fractal.set_colors, colors);
  }
  set_opacities(...values: number[]) {
    return this.invoke(this.newton.set_opacities, ...values);
  }
}
const fractalData = record_dtype(["point", 3]);
const mandelbrotUniforms = uniform_block_dtype(
  ...COMMON_UNIFORMS,
  ["scale_factor", 1],
  ["offset", 3],
  ["parameter", 2],
  ["opacity", 1],
  ["n_steps", 1],
  ["mandelbrot", 1],
  ["colors", 4, N_MANDELBROT_COLORS],
);
const newtonUniforms = uniform_block_dtype(
  ...COMMON_UNIFORMS,
  ["scale_factor", 1],
  ["offset", 3],
  ["n_roots", 1],
  ["n_steps", 1],
  ["julia_highlight", 1],
  ["saturation_factor", 1],
  ["black_for_cycles", 1],
  ["is_parameter_space", 1],
  ["coefs", 4, MAX_DEGREE + 1],
  ["roots", 4, MAX_DEGREE],
  ["colors", 4, MAX_DEGREE],
);
// Offsets into the portable frame packet, not the aligned WGSL block.
const paramOffsets = new Map<string, number>(
  Object.entries({
    scale_factor: 0,
    offset: 1,
    n_steps: 44,
    mandelbrot: 45,
    opacity: 46,
    parameter: 48,
    n_roots: 52,
    julia_highlight: 53,
    saturation_factor: 54,
    black_for_cycles: 55,
    is_parameter_space: 56,
    coefs: 60,
    roots: 84,
    colors: 104,
  }),
);
export abstract class PlaneFractal extends Mobject {
  override readonly verts_per_record = 6;
  protected override get rgba_attribute() {
    return null;
  }
  override get data_dtype() {
    return fractalData;
  }
  override init_data() {
    this.set_points([UL, DL, UR, DR]);
  }
  override get_uniforms() {
    const block = super.get_uniforms();
    for (const { name, size, count } of block.dtype.fields) {
      const offset = paramOffsets.get(name);
      if (offset !== undefined)
        block.set(name, this.params.subarray(offset, offset + size * count));
    }
    return block;
  }
  protected override apply_specific_uniforms(block: Uniforms) {
    if (
      block.has("n_roots") &&
      (block.component("n_roots") < 0 ||
        block.component("n_roots") > MAX_DEGREE)
    )
      throw new RangeError("Invalid root count");
    this.set_n_steps(block.component("n_steps"));
    this.set_scale_factor(block.component("scale_factor"));
    for (const { name } of block.dtype.fields) {
      const offset = paramOffsets.get(name);
      if (offset !== undefined) this.params.set(block.row(0, name), offset);
    }
  }
  protected params = new Float64Array(FRACTAL_FLOATS);
  abstract set_colors(colors: readonly string[]): this;
  constructor(
    readonly plane: ComplexPlane,
    options: RenderOptions = {},
  ) {
    super(options);
    this.match_plane(plane);
  }
  override get animate(): FractalBuilder {
    return new FractalBuilder(this);
  }
  match_plane(plane: ComplexPlane) {
    return this.set_scale_factor(plane.get_x_unit_size())
      .set_offset(plane.n2p(0))
      .replace(plane, 0, true);
  }
  set_scale_factor(value: number) {
    if (!Number.isFinite(value) || !value)
      throw new RangeError("Invalid fractal scale");
    this.params[0] = value;
    return this;
  }
  set_offset(value: Vec3) {
    this.params.set(value, 1);
    return this;
  }
  set_n_steps(value: number) {
    if (
      !Number.isFinite(value) ||
      value < -(2 ** 31) ||
      value > MAX_FRACTAL_STEPS
    )
      throw new RangeError("Fractal iteration count outside shader i32 range");
    this.params[44] = value;
    return this;
  }
  // As at the pin, set_color cannot override an orbit-dependent palette.
  override set_color(_color: string, _opacity?: number, _recurse = true) {
    return this;
  }
  override copy(deep = false): this {
    if (deep) return this.deepcopy();
    const result = super.copy();
    result.params = this.params.slice();
    return result;
  }
  protected override copy_data(other: Mobject) {
    if (!(other instanceof PlaneFractal))
      throw new TypeError("Fractal data required");
    super.copy_data(other);
    this.params = other.params.slice();
  }
  override interpolate(
    a: Mobject,
    b: Mobject,
    t: number,
    path_func?: import("../utils/math.js").PathFunction,
  ) {
    if (
      !(a instanceof PlaneFractal && b instanceof PlaneFractal) ||
      a.params[47] !== b.params[47]
    )
      throw new TypeError("Incompatible fractal families");
    super.interpolate(a, b, t, path_func);
    this.params = a.params.map((v, i) => interpolate(v, at(b.params, i), t));
    return this;
  }
  command(
    clip: (point: Vec3) => Row,
    camera: Vec3,
    light: Vec3,
  ): FractalCommand {
    const data = new Float32Array(this.params);
    const scale = at(this.params, 0);
    if (this.get_num_points() !== 4)
      throw new RangeError("Fractal requires four corners");
    this.get_points().forEach((p, i) => {
      data.set(clip(p), 4 * i);
      data.set(this.clip_distances(p), 140 + 4 * i);
      data.set(
        p.map((v, k) => (v - at(this.params, k + 1)) / scale),
        16 + 4 * i,
      );
    });
    data.set(this.shading, 32);
    data.set(camera, 36);
    data.set(light, 40);
    validateFractal(data);
    return { kind: "fractal", depth_test: this.depth_test, data };
  }
}
interface FractalOptions extends RenderOptions {
  colors?: readonly string[];
  n_steps?: number;
  opacity?: number;
}
export interface MandelbrotOptions extends FractalOptions {
  parameter?: ComplexInput;
  mandelbrot?: boolean;
}
export class MandelbrotFractal extends PlaneFractal {
  override readonly shader_file = "mandelbrot_fractal.wgsl";
  protected override get uniform_layout() {
    return mandelbrotUniforms;
  }
  constructor(
    plane: ComplexPlane,
    {
      colors = MANDELBROT_COLORS,
      n_steps = 300,
      parameter = 0,
      opacity = 1,
      mandelbrot = true,
      ...options
    }: MandelbrotOptions = {},
  ) {
    super(plane, options);
    this.set_colors(colors)
      .set_n_steps(n_steps)
      .set_parameter(parameter)
      .set_opacity(opacity);
    this.params[45] = Number(mandelbrot);
  }
  set_colors(colors: readonly string[]) {
    this.params.set(as_color_rows(colors, 9).flat(), 104);
    return this;
  }
  set_parameter(value: ComplexInput) {
    const c = complex(value);
    this.params.set([c.real, c.imag], 48);
    return this;
  }
  override set_opacity(opacity: number, _recurse = true) {
    this.params[46] = opacity;
    return this;
  }
  override get_opacity() {
    return at(this.params, 46);
  }
}
export class JuliaFractal extends MandelbrotFractal {
  constructor(
    plane: ComplexPlane,
    options: Omit<MandelbrotOptions, "mandelbrot"> = {},
  ) {
    super(plane, { n_steps: 100, ...options, mandelbrot: false });
  }
  set_c(value: ComplexInput) {
    return this.set_parameter(value);
  }
}
export interface NewtonOptions extends FractalOptions {
  coefs?: readonly ComplexInput[];
  roots?: readonly ComplexInput[];
  julia_highlight?: number;
  saturation_factor?: number;
  black_for_cycles?: boolean;
  is_parameter_space?: boolean;
}
export class NewtonFractal extends PlaneFractal {
  override readonly shader_file = "newton_fractal.wgsl";
  protected override get uniform_layout() {
    return newtonUniforms;
  }
  coefs: readonly Z[] = [];
  roots: readonly Z[] = [];
  constructor(
    plane: ComplexPlane,
    {
      coefs = [-1, 0, 0, 1],
      roots,
      colors = NEWTON_ROOT_COLORS,
      n_steps = 30,
      julia_highlight = 0,
      saturation_factor = 0,
      opacity = 1,
      black_for_cycles = false,
      is_parameter_space = false,
      ...options
    }: NewtonOptions = {},
  ) {
    super(plane, options);
    this.params[47] = 1;
    this.set_colors(colors);
    if (roots === undefined) this.set_coefs(coefs);
    else this.set_roots(roots);
    this.set_n_steps(n_steps)
      .set_julia_highlight(julia_highlight)
      .set_saturation_factor(saturation_factor)
      .set_opacity(opacity);
    this.params[55] = Number(black_for_cycles);
    this.params[56] = Number(is_parameter_space);
  }
  set_coefs(values: readonly ComplexInput[], reset_roots = true) {
    const coefs = values.map(complex);
    const roots = reset_roots ? coefficients_to_roots(coefs) : undefined;
    this.coefs = coefs;
    this.params.set(as_complex_pairs(coefs, 6).flat(), 60);
    if (roots) this.set_roots(roots, false);
    return this;
  }
  set_roots(values: readonly ComplexInput[], reset_coefs = true) {
    const roots = values.map(complex);
    if (reset_coefs) this.set_coefs(roots_to_coefficients(roots), false);
    this.roots = roots;
    this.params.set(as_complex_pairs(roots, 5).flat(), 84);
    this.params[52] = Math.min(roots.length, 5);
    return this;
  }
  set_colors(colors: readonly string[]) {
    this.params.set(as_color_rows(colors, 5).flat(), 104);
    return this;
  }
  set_julia_highlight(radius: number) {
    this.params[53] = radius;
    return this;
  }
  set_saturation_factor(value: number) {
    this.params[54] = value;
    return this;
  }
  set_opacities(...values: number[]) {
    if (values.length > 5)
      throw new RangeError("Only five Newton palette rows");
    values.forEach((v, i) => (this.params[107 + 4 * i] = v));
    return this;
  }
  override set_opacity(opacity: number, _recurse = true) {
    return this.set_opacities(...Array<number>(5).fill(opacity));
  }
  override get_opacity() {
    return at(this.params, 107);
  }
  protected override copy_data(other: Mobject) {
    if (!(other instanceof NewtonFractal))
      throw new TypeError("Newton data required");
    super.copy_data(other);
    this.coefs = other.coefs;
    this.roots = other.roots;
  }
}
export class MetaNewtonFractal extends NewtonFractal {
  constructor(
    plane: ComplexPlane,
    {
      fixed_roots = [-1, 1],
      ...options
    }: Omit<NewtonOptions, "is_parameter_space"> & {
      fixed_roots?: readonly ComplexInput[];
    } = {},
  ) {
    super(plane, {
      n_steps: 300,
      black_for_cycles: true,
      ...options,
      is_parameter_space: true,
    });
    this.set_fixed_roots(fixed_roots);
  }
  set_fixed_roots(roots: readonly ComplexInput[]) {
    super.set_roots(roots, false);
    this.params[52] = 3;
    return this;
  }
}
