import { VDrawing } from "../../renderer/drawing.js";
import { record_dtype, StructuredArray } from "../../utils/structured-array.js";
import {
  COMMON_UNIFORMS,
  uniform_block_dtype,
  type Uniforms,
} from "../../renderer/shader-source.js";
import {
  approx_smooth_quadratic_bezier_handles,
  smooth_quadratic_path,
} from "../../utils/splines.js";
// ManimGL mobject/types/vectorized_mobject.py, MIT (see LICENSE.manim.md).
import { AnimationBuilder, Mobject, type RenderOptions } from "../mobject.js";
import {
  BLACK,
  DEFAULT_VMOBJECT_FILL_COLOR,
  DEFAULT_VMOBJECT_STROKE_COLOR,
  DEFAULT_STROKE_WIDTH,
} from "../../constants.js";
import {
  normalize,
  OUT,
  DOWN,
  dot,
  matvec,
  rotation_between_vectors,
  get_norm,
  quadratic_bezier_points_for_arc,
  TAU,
  type Vec3,
  ORIGIN,
  add,
  sub,
  mul,
  midpoint,
  cross,
  get_dist,
  angle_between_vectors,
  DEG,
  find_intersection,
  line_intersects_path,
  boxes_are_disjoint,
  bezier,
  partial_quadratic_bezier_points,
  get_quadratic_approximation_of_cubic,
  integer_interpolate,
  interpolate,
} from "../../utils/math.js";

export interface VectorStyle extends RenderOptions {
  shading?: Vec3;
  texture_filter?: "linear" | "nearest";
  flat_stroke?: boolean;
  color?: string;
  fill_color?: string;
  fill_opacity?: number;
  stroke_color?: string;
  stroke_width?: number | readonly number[];
  stroke_opacity?: number;
  anti_alias_width?: number;
  fill_border_width?: number;
  joint_roundness?: number;
  stroke_width_in_scene_units?: boolean;
  stroke_behind?: boolean;
  long_lines?: boolean;
  use_simple_quadratic_approx?: boolean;
}
type RGBA = readonly [number, number, number, number];
export interface VectorPaint {
  fill_color?: string | readonly string[];
  fill_opacity?: number | readonly number[];
  fill_rgba?: RGBA;
  fill_rgba_end?: RGBA;
  fill_border_width?: number;
  stroke_color?: string | readonly string[];
  stroke_opacity?: number | readonly number[];
  stroke_rgba?: readonly RGBA[];
  stroke_width?: number | readonly number[];
  stroke_behind?: boolean;
  flat_stroke?: boolean;
  shading?: Vec3;
}
type Quadratic = [Vec3, Vec3, Vec3];
const keys = new Set([
  "shading",
  "texture_filter",
  "color",
  "fill_color",
  "fill_opacity",
  "stroke_color",
  "stroke_width",
  "stroke_opacity",
  "anti_alias_width",
  "fill_border_width",
  "joint_roundness",
  "stroke_width_in_scene_units",
  "stroke_behind",
  "depth_test",
  "is_fixed_in_frame",
  "z_index",
  "flat_stroke",
  "long_lines",
  "use_simple_quadratic_approx",
]);
function at<T>(items: readonly T[], index: number): T {
  const value = items.at(index);
  if (value === undefined)
    throw new RangeError("Missing vector point or curve");
  return value;
}
function rgba(color: string, opacity: number): RGBA {
  if (typeof color !== "string" || !/^#[a-f0-9]{6}$/i.test(color))
    throw new TypeError("Expected #RRGGBB");
  const channel = (i: number) =>
    Math.fround(parseInt(color.slice(i, i + 2), 16) / 255);
  return [channel(1), channel(3), channel(5), Math.fround(opacity)];
}
const hex = (c: RGBA) =>
  "#" +
  c
    .slice(0, 3)
    .map((v) =>
      Math.round(v * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")
    .toUpperCase();
function finite(x: number) {
  if (!Number.isFinite(x)) throw new RangeError("Expected finite scalar style");
  return x;
}
function change(c: RGBA, color?: string, opacity?: number): RGBA {
  const alpha = finite(opacity ?? c[3]);
  return color === undefined
    ? [c[0], c[1], c[2], Math.fround(alpha)]
    : rgba(color, alpha);
}
function blend(a: RGBA, b: RGBA, t: number): RGBA {
  const f = (i: 0 | 1 | 2 | 3) => Math.fround(interpolate(a[i], b[i], t));
  return [f(0), f(1), f(2), f(3)];
}
function tuple(p: readonly Vec3[], n: number): Quadratic {
  return [at(p, 2 * n), at(p, 2 * n + 1), at(p, 2 * n + 2)];
}
export class VectorAnimationBuilder extends AnimationBuilder {
  private get vector() {
    if (!(this.target instanceof VMobject))
      throw new TypeError("Expected vector target");
    return this.target;
  }
  set_fill(...args: Parameters<VMobject["set_fill"]>) {
    return this.invoke(this.vector.set_fill, ...args);
  }
  set_stroke(...args: Parameters<VMobject["set_stroke"]>) {
    return this.invoke(this.vector.set_stroke, ...args);
  }
  set_fill_gradient_points(
    ...args: Parameters<VMobject["set_fill_gradient_points"]>
  ) {
    return this.invoke(this.vector.set_fill_gradient_points, ...args);
  }
  set_backstroke(...args: Parameters<VMobject["set_backstroke"]>) {
    return this.invoke(this.vector.set_backstroke, ...args);
  }
  set_joint_roundness(...args: Parameters<VMobject["set_joint_roundness"]>) {
    return this.invoke(this.vector.set_joint_roundness, ...args);
  }
  set_stroke_width_in_scene_units(
    ...args: Parameters<VMobject["set_stroke_width_in_scene_units"]>
  ) {
    return this.invoke(this.vector.set_stroke_width_in_scene_units, ...args);
  }
  set_scale_stroke_with_zoom(
    ...args: Parameters<VMobject["set_scale_stroke_with_zoom"]>
  ) {
    return this.invoke(this.vector.set_scale_stroke_with_zoom, ...args);
  }
  set_color_by_proportion(
    ...args: Parameters<VMobject["set_color_by_proportion"]>
  ) {
    return this.invoke(this.vector.set_color_by_proportion, ...args);
  }
  subdivide_curves_by_condition(
    ...args: Parameters<VMobject["subdivide_curves_by_condition"]>
  ) {
    return this.invoke(this.vector.subdivide_curves_by_condition, ...args);
  }
  subdivide_sharp_curves(
    ...args: Parameters<VMobject["subdivide_sharp_curves"]>
  ) {
    return this.invoke(this.vector.subdivide_sharp_curves, ...args);
  }
  subdivide_intersections(
    ...args: Parameters<VMobject["subdivide_intersections"]>
  ) {
    return this.invoke(this.vector.subdivide_intersections, ...args);
  }
  make_approximately_smooth(
    ...args: Parameters<VMobject["make_approximately_smooth"]>
  ) {
    return this.invoke(this.vector.make_approximately_smooth, ...args);
  }
  append_vectorized_mobject(
    ...args: Parameters<VMobject["append_vectorized_mobject"]>
  ) {
    return this.invoke(this.vector.append_vectorized_mobject, ...args);
  }
  insert_n_curves(...args: Parameters<VMobject["insert_n_curves"]>) {
    return this.invoke(this.vector.insert_n_curves, ...args);
  }
}
const vectorLayout = uniform_block_dtype(
  ...COMMON_UNIFORMS,
  ["anti_alias_width", 1],
  ["joint_roundness", 1],
  ["flat_stroke", 1],
  ["stroke_width_in_scene_units", 1],
  ["unit_normal", 3],
  ["fill_rgba", 4],
  ["fill_rgba_end", 4],
  ["gradient_start", 3],
  ["gradient_end", 3],
  ["fill_border_width", 1],
);
// Replacing point rows changes the key. Append changes length; reversing or
// overwriting existing rows invalidates explicitly. Extension code which edits
// rows in place must call set_subpath_range after writing.
const subpathRanges = new WeakMap<
  readonly Vec3[],
  { ends: number[]; offsets: Int32Array }
>();
const vectorDataLayout = record_dtype(
  ["point", 3],
  ["stroke_rgba", 4],
  ["stroke_width", 1],
  ["subpath_range", 2],
);
export class VMobject extends Mobject {
  static triggers_refresh<T extends VMobject, A extends unknown[]>(
    method: (this: T, ...args: A) => unknown,
    refresh = true,
  ) {
    return function (this: T, ...args: A) {
      method.apply(this, args);
      if (refresh) {
        this.set_subpath_range();
        this.refresh_unit_normal();
      }
      return this;
    };
  }

  override get drawing_class(): typeof VDrawing {
    return VDrawing;
  }
  protected static override readonly initialization: "vector" | "manual" =
    "vector";
  private readonly initialPaint: VectorPaint;
  protected override get uniform_layout() {
    return vectorLayout;
  }
  override get_uniforms() {
    return super.get_uniforms().update({
      anti_alias_width: this.anti_alias_width,
      joint_roundness: this.joint_roundness,
      flat_stroke: Number(this.flat_stroke),
      stroke_width_in_scene_units: Number(this.stroke_width_in_scene_units),
      unit_normal: this.get_unit_normal(),
      fill_rgba: this.fill,
      fill_rgba_end: this.fillEnd,
      gradient_start: this.gradient?.[0] ?? ORIGIN,
      gradient_end: this.gradient?.[1] ?? ORIGIN,
      fill_border_width: this.fill_border_width,
    });
  }
  protected override apply_specific_uniforms(u: Uniforms) {
    const normal = u.vector("unit_normal");
    const current = this.get_unit_normal();
    if (normal.some((v, i) => v !== Math.fround(at(current, i)))) {
      this.normalOverride = {
        value: Object.freeze(normal),
        points: this.points.map(([x, y, z]): Vec3 => [x, y, z]),
      };
    }

    this.anti_alias_width = u.component("anti_alias_width");
    this.joint_roundness = u.component("joint_roundness");
    this.flat_stroke = !!u.component("flat_stroke");
    this.stroke_width_in_scene_units = !!u.component(
      "stroke_width_in_scene_units",
    );
    this.fill_border_width = u.component("fill_border_width");
    this.fill = [...u.vector("fill_rgba"), u.component("fill_rgba", 3)];
    this.fillEnd = [
      ...u.vector("fill_rgba_end"),
      u.component("fill_rgba_end", 3),
    ];
    const a = u.vector("gradient_start"),
      b = u.vector("gradient_end");
    this.gradient =
      a.some((x) => x !== 0) || b.some((x) => x !== 0) ? [a, b] : undefined;
  }

  protected override get rgba_attribute() {
    return "stroke_rgba";
  }
  override get animate(): VectorAnimationBuilder {
    return new VectorAnimationBuilder(this);
  }
  make_smooth_after_applying_functions = false;
  override apply_function(fn: (p: Vec3) => Vec3, make_smooth = false) {
    super.apply_function(fn);
    if (make_smooth || this.make_smooth_after_applying_functions)
      this.make_smooth(true);
    return this;
  }
  label?: number | string | VMobject;
  private fill: RGBA;
  private fillEnd: RGBA;
  private gradient?: readonly [Vec3, Vec3];
  private strokeWidthValue = DEFAULT_STROKE_WIDTH;
  private widthProfile?: readonly number[];
  // JS subclass constructors build geometry after super(style), while
  // Python applies its initial style only after init_points.
  private initialWidths = false;
  private set_width_profile(width: number | readonly number[]) {
    this.initialWidths = false;
    if (typeof width === "number") {
      this.strokeWidthValue = Math.fround(finite(width));
      this.widthProfile = undefined;
    } else {
      if (!width.length) throw new RangeError("Empty stroke width profile");
      this.widthProfile = Object.freeze(
        width.map((w) => Math.fround(finite(w))),
      );
      this.strokeWidthValue = at(this.widthProfile, 0);
    }
  }
  stroke_width_at(index: number) {
    const profile = this.widthProfile;
    if (!profile || this.points.length <= 1) return this.strokeWidthValue;
    if (profile.length === this.points.length) return at(profile, index);
    const t = (profile.length - 1) * (index / (this.points.length - 1));
    return Math.fround(
      interpolate(at(profile, Math.floor(t)), at(profile, Math.ceil(t)), t % 1),
    );
  }
  get_stroke_widths() {
    return this.points.map((_, i) => this.stroke_width_at(i));
  }
  get_style() {
    return {
      fill_rgba: this.get_fill_rgba(),
      fill_rgba_end: [...this.fillEnd] as const,
      fill_border_width: this.fill_border_width,
      stroke_rgba: this.colors.length
        ? this.colors.map((_, i) => this.get_stroke_rgba(i))
        : [this.get_stroke_rgba()],
      stroke_width: this.points.length
        ? this.get_stroke_widths()
        : [this.strokeWidthValue],
      stroke_behind: this.stroke_behind,
      flat_stroke: this.flat_stroke,
      shading: this.get_shading(),
    };
  }
  set_style(style: VectorPaint, recurse = true) {
    const { fill_rgba, fill_rgba_end, stroke_rgba, shading } = style;
    if (stroke_rgba?.length === 0) throw new RangeError("Empty stroke profile");
    for (const m of this.vectors(recurse)) {
      if (fill_rgba) {
        m.fill = [...fill_rgba];
        m.fillEnd = [...(fill_rgba_end ?? fill_rgba)];
        if (style.fill_border_width !== undefined)
          m.fill_border_width = finite(style.fill_border_width);
      } else
        m.set_fill(
          style.fill_color,
          style.fill_opacity,
          style.fill_border_width,
          undefined,
          false,
        );
      if (stroke_rgba) {
        m.defaultColor = [...at(stroke_rgba, 0)];
        m.set_stroke_rgba(
          m.points.map((_, i) => {
            const t =
              ((stroke_rgba.length - 1) * i) / Math.max(1, m.points.length - 1);
            return blend(
              at(stroke_rgba, Math.floor(t)),
              at(stroke_rgba, Math.ceil(t)),
              t % 1,
            );
          }),
        );
      }
      m.set_stroke(
        stroke_rgba ? undefined : style.stroke_color,
        style.stroke_width,
        stroke_rgba ? undefined : style.stroke_opacity,
        style.stroke_behind,
        style.flat_stroke,
        false,
      );
      if (shading) m.set_shading(...shading, false);
    }
    return this;
  }
  match_style(other: VMobject, recurse = true) {
    this.set_style(other.get_style(), false);
    if (!recurse || !this.submobjects.length) return this;
    const a = this.submobjects,
      b = other.submobjects.length ? other.submobjects : [other],
      n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const dest = at(a, Math.floor((i * a.length) / n)),
        source = at(b, Math.floor((i * b.length) / n));
      if (!(dest instanceof VMobject && source instanceof VMobject))
        throw new TypeError("Expected vector families");
      dest.match_style(source);
    }
    return this;
  }
  match_fill_uniforms(other: VMobject) {
    this.fill = other.fill;
    this.fillEnd = other.fillEnd;
    this.gradient = other.gradient;
    return this;
  }
  anti_alias_width: number;
  fill_border_width: number;
  joint_roundness: number;
  stroke_width_in_scene_units: boolean;
  stroke_behind: boolean;
  flat_stroke: boolean;
  long_lines: boolean;
  use_simple_quadratic_approx: boolean;
  tolerance_for_point_equality = 1e-8;
  constructor(style: VectorStyle = {}) {
    super({
      shading: style.shading,
      texture_filter: style.texture_filter,
      depth_test: style.depth_test,
      z_index: style.z_index,
      is_fixed_in_frame: style.is_fixed_in_frame,
      color: style.stroke_color ?? style.color ?? DEFAULT_VMOBJECT_STROKE_COLOR,
      opacity: finite(style.stroke_opacity ?? 1),
    });
    for (const k of Object.keys(style))
      if (!keys.has(k)) throw new TypeError("Unsupported vector option: " + k);
    this.fill = rgba(
      style.fill_color ?? style.color ?? DEFAULT_VMOBJECT_FILL_COLOR,
      finite(style.fill_opacity ?? 0),
    );
    this.fillEnd = this.fill;
    this.flat_stroke = style.flat_stroke ?? false;
    this.set_width_profile(style.stroke_width ?? DEFAULT_STROKE_WIDTH);
    this.initialWidths = !!this.widthProfile;
    this.anti_alias_width = this.depth_test
      ? 0
      : finite(style.anti_alias_width ?? 1.5);
    this.fill_border_width = finite(style.fill_border_width ?? 0);
    this.joint_roundness = finite(style.joint_roundness ?? 0);
    this.stroke_width_in_scene_units =
      style.stroke_width_in_scene_units ?? false;
    this.stroke_behind = style.stroke_behind ?? false;
    this.long_lines = style.long_lines ?? false;
    this.use_simple_quadratic_approx =
      style.use_simple_quadratic_approx ?? false;
    this.initialPaint = {
      fill_color:
        style.fill_color ?? style.color ?? DEFAULT_VMOBJECT_FILL_COLOR,
      fill_opacity: style.fill_opacity ?? 0,
      fill_border_width: this.fill_border_width,
      stroke_color: this.color,
      stroke_opacity: this.opacity,
      stroke_width: this.widthProfile ?? this.strokeWidthValue,
      stroke_behind: this.stroke_behind,
    };
    if (new.target.initialization === "vector") this.initialize_mobject();
  }
  override init_colors() {
    // Constructor-built shapes add their geometry after super(); they already
    // have these defaults. Hooks may instead have populated a whole family.
    if (this.points.length || this.submobjects.length) {
      const paint = this.initialPaint;
      this.set_stroke(
        paint.stroke_color,
        paint.stroke_width,
        paint.stroke_opacity,
        paint.stroke_behind,
      );
      this.set_fill(
        paint.fill_color,
        paint.fill_opacity,
        paint.fill_border_width,
      );
      this.set_shading(...this.shading);
      this.set_flat_stroke(this.flat_stroke);
    }
    return this;
  }
  override get_group_class(): new (...objects: Mobject[]) => VMobject {
    return VGroup;
  }
  override replace_submobject(i: number, child: Mobject) {
    if (!(child instanceof VMobject))
      throw new TypeError("Vector children must be VMobjects");
    return super.replace_submobject(i, child);
  }
  override insert_submobject(i: number, child: Mobject) {
    if (!(child instanceof VMobject))
      throw new TypeError("Vector children must be VMobjects");
    return super.insert_submobject(i, child);
  }
  override add(...objects: Mobject[]) {
    if (objects.some((m) => !(m instanceof VMobject)))
      throw new TypeError("Vector children must be VMobjects");
    return super.add(...objects);
  }
  fill_group?: VMobject;
  draw_fills_together(draw_together = true) {
    for (const mob of this.vectors(true))
      mob.fill_group = draw_together ? this : undefined;
    return this;
  }
  draw_fills_together_if_disjoint() {
    const mins: Vec3[] = [],
      maxs: Vec3[] = [];
    for (const mob of this.vectors(true)) {
      if (!mob.has_points() || !mob.has_fill()) continue;
      // Deliberately exclude descendants from each individual box.
      const lo: [number, number, number] = [Infinity, Infinity, Infinity];
      const hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
      for (const p of mob.points)
        for (const axis of [0, 1, 2] as const) {
          lo[axis] = Math.min(lo[axis], p[axis]);
          hi[axis] = Math.max(hi[axis], p[axis]);
        }
      mins.push(lo);
      maxs.push(hi);
    }
    if (boxes_are_disjoint(mins, maxs)) return this.draw_fills_together();
    for (const mob of this.vectors(true))
      if (mob.fill_group === this) mob.fill_group = undefined;
    return this;
  }
  override get_grid(...args: Parameters<Mobject["get_grid"]>): VMobject {
    const result = super.get_grid(...args);
    if (!(result instanceof VMobject))
      throw new TypeError("Vector grid requires vector group");
    return result.draw_fills_together_if_disjoint();
  }
  override copy(deep = false): this {
    if (deep) return this.deepcopy();
    const result = super.copy();
    const originals = Array.from(this.vectors(true)),
      copies = Array.from(result.vectors(true));
    const matching = new Map(originals.map((member, i) => [member, copies[i]]));
    for (const [i, mob] of copies.entries()) {
      const group = originals[i]?.fill_group;
      mob.fill_group = group ? matching.get(group) : undefined;
    }
    return result;
  }
  private *vectors(recurse: boolean) {
    for (const m of this.get_family(recurse)) {
      if (!(m instanceof VMobject))
        throw new TypeError("Vector family required");
      yield m;
    }
  }
  get_fill_rgba(): RGBA {
    return [...this.fill];
  }
  get_stroke_rgba(index = 0): RGBA {
    return [...(this.colors[index] ?? this.defaultColor)];
  }
  get_fill_opacity() {
    return this.fill[3];
  }
  get_stroke_colors() {
    return this.colors.map(hex);
  }
  get_stroke_opacities() {
    return this.colors.map((c) => c[3]);
  }
  set_stroke_rgba(records: readonly RGBA[]) {
    if (records.length !== this.points.length)
      throw new RangeError("Expected one stroke color per point");
    this.colors = records.map(([r, g, b, a]) => [
      Math.fround(finite(r)),
      Math.fround(finite(g)),
      Math.fround(finite(b)),
      Math.fround(finite(a)),
    ]);
    return this;
  }
  get_stroke_opacity() {
    return this.get_stroke_rgba()[3];
  }
  get_stroke_width() {
    return this.strokeWidthValue;
  }
  get_anti_alias_width() {
    return this.anti_alias_width;
  }
  get_stroke_width_in_scene_units() {
    return this.stroke_width_in_scene_units;
  }
  set_stroke_width_in_scene_units(value = true, recurse = true) {
    for (const mob of this.vectors(recurse))
      mob.stroke_width_in_scene_units = value;
    return this;
  }
  set_scale_stroke_with_zoom(value = true, recurse = true) {
    return this.set_stroke_width_in_scene_units(value, recurse);
  }
  get_scale_stroke_with_zoom() {
    return this.get_stroke_width_in_scene_units();
  }
  set_joint_roundness(roundness: number, recurse = true) {
    const value = finite(Math.fround(roundness));
    for (const mob of this.vectors(recurse)) mob.joint_roundness = value;
    return this;
  }
  get_joint_roundness() {
    return this.joint_roundness;
  }
  set_backstroke(
    color: string | readonly string[] = BLACK,
    width: number | readonly number[] = 3,
  ) {
    return this.set_stroke(color, width, undefined, true);
  }
  set_color_by_proportion(prop_to_color: (t: number) => string) {
    const n = this.points.length;
    return this.set_stroke(
      Array.from({ length: n }, (_, i) =>
        prop_to_color(i / Math.max(1, n - 1)),
      ),
    );
  }
  get_fill_colors(): [string, string] {
    return [hex(this.fill), hex(this.fillEnd)];
  }
  // Compatibility no-op, as in vectorized_mobject.py:617. The pin no
  // longer switches between fill algorithms.
  use_winding_fill(_value = true, _recurse = true) {
    return this;
  }
  get_fill_color() {
    return hex(this.fill);
  }
  get_stroke_color() {
    return hex(this.get_stroke_rgba());
  }
  has_fill() {
    return Math.max(this.fill[3], this.fillEnd[3]) !== 0;
  }
  has_stroke() {
    return (
      (this.widthProfile
        ? this.get_stroke_widths().some((w) => w !== 0)
        : this.strokeWidthValue !== 0) &&
      (this.colors.length
        ? this.colors.some((c) => c[3] !== 0)
        : this.get_stroke_opacity() !== 0)
    );
  }
  override get_color() {
    return this.has_fill() ? this.get_fill_color() : this.get_stroke_color();
  }
  override get_opacity() {
    return this.has_fill()
      ? this.get_fill_opacity()
      : this.get_stroke_opacity();
  }
  has_fill_gradient() {
    return this.fill.some((v, i) => v !== this.fillEnd[i]);
  }
  set_fill(
    color?: string | readonly string[],
    opacity?: number | readonly number[],
    border_width?: number,
    gradient_direction?: Vec3,
    recurse = true,
  ) {
    const colors = typeof color === "string" ? [color] : color;
    const alphas = typeof opacity === "number" ? [opacity] : opacity;
    if (colors?.length === 0 || alphas?.length === 0)
      throw new RangeError("Empty gradient");
    for (const m of this.vectors(recurse)) {
      const first = change(m.fill, colors?.[0], alphas?.[0]);
      const second = change(
        m.fillEnd,
        colors?.[1] ?? colors?.[0],
        alphas?.[1] ?? alphas?.[0],
      );
      m.fill = first;
      m.fillEnd = second;
      if (border_width !== undefined)
        m.fill_border_width = finite(border_width);
    }
    if (gradient_direction || ((colors || alphas) && this.has_fill_gradient()))
      this.set_fill_gradient_points(gradient_direction, recurse);
    return this;
  }
  set_fill_gradient_points(direction?: Vec3, recurse = true) {
    const axis = normalize(
      direction ??
        (this.gradient ? sub(this.gradient[1], this.gradient[0]) : ORIGIN),
      [1, 0, 0],
    );
    const [min, c, max] = this.get_bounding_box();
    const reach = dot(
      [Math.abs(axis[0]), Math.abs(axis[1]), Math.abs(axis[2])],
      mul(sub(max, min), 0.5),
    );
    const offset = mul(axis, reach);
    for (const m of this.vectors(recurse))
      m.gradient = [sub(c, offset), add(c, offset)];
    return this;
  }
  fill_color_at(point: Vec3): RGBA {
    if (!this.gradient) return this.fill;
    const [start, end] = this.gradient,
      axis = sub(end, start);
    return blend(
      this.fill,
      this.fillEnd,
      dot(sub(point, start), axis) / Math.max(dot(axis, axis), 1e-8),
    );
  }
  protected override transform_point_rows(
    moved: (rows: readonly Vec3[]) => Vec3[],
  ) {
    super.transform_point_rows(moved);
    if (this.gradient) {
      this.gradient = [
        at(moved([this.gradient[0]]), 0),
        at(moved([this.gradient[1]]), 0),
      ];
    }
  }
  protected override transform_points(fn: (p: Vec3) => Vec3) {
    super.transform_points(fn);
    if (this.gradient)
      this.gradient = [fn(this.gradient[0]), fn(this.gradient[1])];
  }
  set_stroke(
    color?: string | readonly string[],
    width?: number | readonly number[],
    opacity?: number | readonly number[],
    behind?: boolean,
    flat?: boolean,
    recurse = true,
  ) {
    const palette = typeof color === "string" ? [color] : color;
    const alphas = typeof opacity === "number" ? [opacity] : opacity;
    if (
      (!palette?.length && palette !== undefined) ||
      (!alphas?.length && alphas !== undefined)
    )
      throw new RangeError("Empty stroke gradient");
    const rgb = palette?.map((c) => rgba(c, 1));
    for (const m of this.vectors(recurse)) {
      if (flat !== undefined) m.flat_stroke = flat;
      if (behind !== undefined) m.stroke_behind = behind;
      m.defaultColor = change(m.defaultColor, palette?.[0], alphas?.[0]);
      if (rgb || alphas)
        m.colors = m.colors.map((c, i) => {
          const fraction = i / Math.max(1, m.colors.length - 1);
          let shade = c,
            alpha = c[3];
          if (rgb) {
            const t = fraction * (rgb.length - 1);
            shade = blend(at(rgb, Math.floor(t)), at(rgb, Math.ceil(t)), t % 1);
          }
          if (alphas) {
            const t = fraction * (alphas.length - 1);
            alpha = Math.fround(
              finite(
                interpolate(
                  at(alphas, Math.floor(t)),
                  at(alphas, Math.ceil(t)),
                  t % 1,
                ),
              ),
            );
          }
          return [shade[0], shade[1], shade[2], alpha];
        });
      if (width !== undefined) m.set_width_profile(width);
    }
    return this;
  }
  set_color_by_gradient(...colors: string[]) {
    if (!this.has_points())
      return this.set_submobject_colors_by_gradient(...colors);
    return this.set_fill(colors).set_stroke(colors);
  }
  override set_color(color: string, opacity?: number, recurse = true) {
    return this.set_fill(
      color,
      opacity,
      undefined,
      undefined,
      recurse,
    ).set_stroke(color, undefined, opacity, undefined, undefined, recurse);
  }
  override fade(darkness = 0.5, recurse = true) {
    const factor = 1 - darkness;
    for (const m of this.get_family(recurse)) {
      if (!(m instanceof VMobject))
        throw new TypeError("Expected vector family");
      m.set_fill(
        undefined,
        factor * m.get_fill_opacity(),
        undefined,
        undefined,
        false,
      );
      m.set_stroke(
        undefined,
        undefined,
        factor * m.get_stroke_opacity(),
        undefined,
        undefined,
        false,
      );
    }
    return this;
  }
  override set_opacity(opacity: number, recurse = true) {
    return this.set_fill(
      undefined,
      opacity,
      undefined,
      undefined,
      recurse,
    ).set_stroke(undefined, undefined, opacity, undefined, undefined, recurse);
  }
  protected override accepts_data(other: Mobject) {
    return other instanceof VMobject;
  }
  protected override copy_data(other: Mobject) {
    if (!(other instanceof VMobject))
      throw new TypeError("Vector state required");
    super.copy_data(other);
    this.normalOverride = other.normalOverride;
    this.fillEnd = other.fillEnd;
    this.gradient = other.gradient;
    this.flat_stroke = other.flat_stroke;
    this.fill = other.fill;
    this.stroke_behind = other.stroke_behind;
    this.strokeWidthValue = other.strokeWidthValue;
    this.widthProfile = other.widthProfile;
    this.initialWidths = other.initialWidths;
    this.anti_alias_width = other.anti_alias_width;
    this.fill_border_width = other.fill_border_width;
    this.joint_roundness = other.joint_roundness;
    this.stroke_width_in_scene_units = other.stroke_width_in_scene_units;
  }
  protected override same_interpolation_data(other: Mobject): boolean {
    if (!(other instanceof VMobject) || !super.same_interpolation_data(other))
      return false;
    const left = this.ranges().offsets,
      right = other.ranges().offsets;
    return (
      left.every((v, i) => v === right[i]) &&
      this.points.every(
        (_, i) => this.stroke_width_at(i) === other.stroke_width_at(i),
      )
    );
  }
  override interpolate(
    a: Mobject,
    b: Mobject,
    t: number,
    path_func?: import("../../utils/math.js").PathFunction,
  ) {
    if (!(a instanceof VMobject && b instanceof VMobject))
      throw new TypeError("Vector endpoints required");
    super.interpolate(a, b, t, path_func);
    if (!this.skip_data_interpolation) {
      if ((a.widthProfile || b.widthProfile) && this.points.length) {
        this.set_width_profile(
          this.points.map((_, i) =>
            interpolate(a.stroke_width_at(i), b.stroke_width_at(i), t),
          ),
        );
      } else
        this.set_width_profile(
          interpolate(a.strokeWidthValue, b.strokeWidthValue, t),
        );
      // Structural fields use keep_larger, not a fractional blend.
      const left = a.ranges().offsets,
        right = b.ranges().offsets;
      const offsets = left.map((value, i) =>
        Math.max(value, right[i] ?? value),
      );
      const ends = new Set<number>();
      for (let i = 1; i < offsets.length; i += 2)
        ends.add((i - 1) / 2 + (offsets[i] ?? 0));
      subpathRanges.set(this.points, {
        offsets,
        ends: [...ends].sort((x, y) => x - y),
      });
      this.defaultColor = blend(a.defaultColor, b.defaultColor, t);
    }
    if (this.skip_uniform_interpolation) return this;
    this.flat_stroke = t < 0.5 ? a.flat_stroke : b.flat_stroke;
    this.fill = blend(a.fill, b.fill, t);
    this.fillEnd = blend(a.fillEnd, b.fillEnd, t);
    if (a.gradient || b.gradient) {
      const endpoint = (i: 0 | 1) =>
        path_func && this.gradient
          ? at(
              path_func(
                [a.gradient?.[i] ?? ORIGIN],
                [b.gradient?.[i] ?? ORIGIN],
                t,
              ),
              0,
            )
          : add(
              mul(a.gradient?.[i] ?? ORIGIN, 1 - t),
              mul(b.gradient?.[i] ?? ORIGIN, t),
            );
      this.gradient = [endpoint(0), endpoint(1)];
    } else this.gradient = undefined;
    this.anti_alias_width = interpolate(
      a.anti_alias_width,
      b.anti_alias_width,
      t,
    );
    this.fill_border_width = interpolate(
      a.fill_border_width,
      b.fill_border_width,
      t,
    );
    this.joint_roundness = interpolate(a.joint_roundness, b.joint_roundness, t);
    this.stroke_width_in_scene_units =
      t < 0.5 ? a.stroke_width_in_scene_units : b.stroke_width_in_scene_units;
    return this;
  }
  override get data_dtype() {
    return vectorDataLayout;
  }
  override get_data() {
    const data = super.get_data();
    data.set("stroke_width", this.get_stroke_widths());
    data.set("subpath_range", this.ranges().offsets);
    data.defaults[7] = this.strokeWidthValue;
    return data;
  }
  override set_data(data: StructuredArray) {
    super.set_data(data);
    if (data.length)
      this.set_width_profile(Array.from(data.column("stroke_width")));
    // The decorated set_data recomputes structural data after the copy.
    return this.set_subpath_range();
  }
  override set_points(points: readonly Vec3[]) {
    if (points.length && points.length % 2 === 0)
      throw new RangeError("Expected 2n+1 quadratic records");
    const n = this.points.length;
    if (
      this.widthProfile &&
      n > 0 &&
      points.length !== n &&
      (!this.initialWidths || n > 1)
    ) {
      const resized = points.map((_, i) =>
        this.stroke_width_at(Math.floor((i * n) / points.length)),
      );
      this.set_width_profile(resized.length ? resized : this.strokeWidthValue);
    }
    this.refresh_unit_normal();
    return super.set_points(points);
  }
  override resize_points(length: number) {
    const previous =
      this.widthProfile && this.has_points()
        ? this.get_stroke_widths()
        : undefined;
    super.resize_points(length);
    if (previous && length && length !== previous.length)
      this.set_width_profile(
        Array.from({ length }, (_, i) => at(previous, i % previous.length)),
      );
    return this;
  }
  append_points(points: readonly Vec3[]) {
    if (points.length % 2)
      throw new RangeError("Expected pairs of handle and anchor");
    if (!this.has_points() && points.length)
      throw new RangeError("Missing initial anchor");
    if (points.length && this.widthProfile && !this.initialWidths) {
      const widths = this.get_stroke_widths();
      this.set_width_profile(
        widths.concat(
          Array<number>(points.length).fill(
            widths.at(-1) ?? this.strokeWidthValue,
          ),
        ),
      );
    }
    this.refresh_unit_normal();
    for (const [x, y, z] of points) {
      this.points.push([Math.fround(x), Math.fround(y), Math.fround(z)]);
      this.colors.push(this.colors.at(-1) ?? this.defaultColor);
    }
    return this.refresh_bounding_box();
  }

  set_anchors_and_handles(anchors: readonly Vec3[], handles: readonly Vec3[]) {
    if (!anchors.length) return this.clear_points();
    if (handles.length + 1 !== anchors.length)
      throw new RangeError("Anchor/handle mismatch");
    const p = [at(anchors, 0)];
    handles.forEach((h, i) => p.push(h, at(anchors, i + 1)));
    return this.set_points(p);
  }
  set_points_as_corners(points: readonly Vec3[]) {
    return this.set_anchors_and_handles(
      points,
      points.slice(1).map((p, i) => midpoint(at(points, i), p)),
    );
  }
  add_points_as_corners(points: readonly Vec3[]) {
    for (const p of points) this.add_line_to(p);
    return this;
  }

  get_last_point() {
    return this.get_end();
  }
  consider_points_equal(a: Vec3, b: Vec3) {
    return sub(a, b).every(
      (x) => Math.abs(x) < this.tolerance_for_point_equality,
    );
  }
  start_new_path(point: Vec3) {
    return this.has_points()
      ? this.append_points([this.get_end(), point])
      : this.set_points([point]);
  }
  has_new_path_started() {
    return (
      this.has_points() &&
      (this.points.length === 1 ||
        this.consider_points_equal(at(this.points, -3), at(this.points, -2)))
    );
  }
  add_subpath(points: readonly Vec3[]) {
    if (!this.has_points()) return this.set_points(points);
    if (points.length % 2 === 0)
      throw new RangeError("Expected odd-length subpath");
    const first = at(points, 0);
    if (!this.consider_points_equal(first, this.get_end()))
      this.start_new_path(first);
    return this.append_points(points.slice(1));
  }
  add_arc_to(
    point: Vec3,
    angle: number,
    n_components = Math.ceil((8 * Math.abs(angle)) / TAU),
    threshold = 1e-3,
  ) {
    if (Math.abs(angle) < threshold) return this.add_line_to(point);
    const start = this.get_end(),
      arc = quadratic_bezier_points_for_arc(angle, n_components);
    const target = sub(point, start),
      initial = at(arc, 0),
      delta = sub(at(arc, -1), initial);
    const rotation = rotation_between_vectors(delta, target),
      scale = get_norm(target) / get_norm(delta);
    return this.append_points(
      arc
        .slice(1)
        .map((p) => add(start, mul(matvec(rotation, sub(p, initial)), scale))),
    );
  }
  add_line_to(point: Vec3, allow_null_line = true) {
    const last = this.get_end();
    if (!allow_null_line && this.consider_points_equal(last, point))
      return this;
    const m = midpoint(last, point);
    return this.append_points(
      this.long_lines
        ? [midpoint(last, m), m, midpoint(m, point), point]
        : [m, point],
    );
  }
  add_quadratic_bezier_curve_to(
    handle: Vec3,
    anchor: Vec3,
    allow_null_curve = true,
  ) {
    const last = this.get_end();
    if (!allow_null_curve && this.consider_points_equal(last, anchor))
      return this;
    return this.append_points([
      this.consider_points_equal(handle, last)
        ? midpoint(handle, anchor)
        : handle,
      anchor,
    ]);
  }
  add_cubic_bezier_curve(a: Vec3, h: Vec3, k: Vec3, b: Vec3) {
    return this.start_new_path(a).add_cubic_bezier_curve_to(h, k, b);
  }
  add_cubic_bezier_curve_to(h: Vec3, k: Vec3, b: Vec3) {
    const a = this.get_end(),
      v = sub(h, a),
      w = sub(b, k);
    if (
      this.use_simple_quadratic_approx &&
      angle_between_vectors(v, w) < 45 * DEG
    )
      return this.add_quadratic_bezier_curve_to(
        find_intersection(a, v, b, mul(w, -1)),
        b,
      );
    const p = get_quadratic_approximation_of_cubic(a, h, k, b),
      m = at(p, 2),
      left = at(p, 1),
      right = at(p, 3);
    return this.append_points([
      this.consider_points_equal(left, a) ? midpoint(left, m) : left,
      m,
      this.consider_points_equal(right, b) ? midpoint(m, right) : right,
      b,
    ]);
  }
  get_reflection_of_last_handle() {
    return sub(mul(this.get_end(), 2), at(this.points, -2));
  }
  add_smooth_curve_to(p: Vec3) {
    return this.has_new_path_started()
      ? this.add_line_to(p)
      : this.add_quadratic_bezier_curve_to(
          this.get_reflection_of_last_handle(),
          p,
        );
  }
  add_smooth_cubic_curve_to(handle: Vec3, p: Vec3) {
    if (!this.has_points()) throw new RangeError("Missing initial anchor");
    return this.add_cubic_bezier_curve_to(
      this.points.length === 1 ? handle : this.get_reflection_of_last_handle(),
      handle,
      p,
    );
  }
  set_points_smoothly(points: readonly Vec3[], approx = true) {
    return this.set_points_as_corners(points).make_smooth(approx);
  }
  is_smooth(angle_tol = DEG) {
    const threshold = Math.cos(angle_tol);
    for (let i = 2; i + 1 < this.points.length; i += 2) {
      const prev = at(this.points, i - 2),
        incoming = at(this.points, i - 1),
        pivot = at(this.points, i);
      if (get_dist(prev, incoming) === 0) continue;
      const a = sub(pivot, incoming),
        b = sub(at(this.points, i + 1), pivot);
      if (dot(a, b) < threshold * get_norm(a) * get_norm(b)) return false;
    }
    return true;
  }
  change_anchor_mode(mode: "jagged" | "true_smooth" | "approx_smooth") {
    if (!["jagged", "true_smooth", "approx_smooth"].includes(mode))
      throw new TypeError("Unknown anchor mode");
    const paths = this.get_subpaths().map((part) => {
      const anchors = part.filter((_, i) => i % 2 === 0);
      if (anchors.length < 2) return part;
      const path =
        mode === "true_smooth" ? smooth_quadratic_path(anchors) : part.slice();
      const handles =
        mode === "approx_smooth"
          ? approx_smooth_quadratic_bezier_handles(anchors)
          : undefined;
      for (let i = 1; i < path.length; i += 2) {
        const a = at(path, i - 1),
          b = at(path, i + 1);
        const h = handles ? at(handles, (i - 1) / 2) : at(path, i);
        path[i] =
          mode === "jagged" || get_dist(h, a) === 0 || get_dist(h, b) === 0
            ? midpoint(a, b)
            : h;
      }
      return path;
    });
    this.clear_points();
    for (const path of paths) this.add_subpath(path);
    return this;
  }
  make_smooth(approx = true, recurse = true) {
    for (const m of this.vectors(recurse))
      if (!m.is_smooth())
        m.change_anchor_mode(approx ? "approx_smooth" : "true_smooth");
    return this;
  }
  make_approximately_smooth(recurse = true) {
    return this.make_smooth(true, recurse);
  }
  subdivide_curves_by_condition(
    tuple_to_subdivisions: (a: Vec3, h: Vec3, b: Vec3) => number,
    recurse = true,
  ) {
    for (const mob of this.vectors(recurse)) {
      if (!mob.has_points()) continue;
      const points: Vec3[] = [at(mob.points, 0)];
      for (const curve of mob.get_bezier_tuples()) {
        const count = tuple_to_subdivisions(...curve);
        if (!Number.isSafeInteger(count))
          throw new RangeError("Expected an integer subdivision count");
        const segments = Math.max(1, count + 1);
        if (points.length + 2 * segments > 16777216)
          throw new RangeError("Subdivision exceeds 2^24 points");
        if (segments === 1) {
          points.push(curve[1], curve[2]);
          continue;
        }
        for (let j = 0; j < segments; j++) {
          const [, handle, end] = partial_quadratic_bezier_points(
            curve,
            j / segments,
            (j + 1) / segments,
          );
          points.push(handle, end);
        }
      }
      mob.set_points(points);
    }
    return this;
  }
  subdivide_sharp_curves(angle_threshold = 30 * DEG, recurse = true) {
    return this.subdivide_curves_by_condition(
      (a, h, b) =>
        Math.trunc(
          angle_between_vectors(sub(h, a), sub(b, h)) / angle_threshold,
        ),
      recurse,
    );
  }
  subdivide_intersections(recurse = true, n_subdivisions = 1) {
    // Upstream captures the receiver's anchors once, even for children.
    const path = this.get_anchors();
    return this.subdivide_curves_by_condition(
      (a, h) => (line_intersects_path(a, h, path) ? n_subdivisions : 0),
      recurse,
    );
  }
  append_vectorized_mobject(other: VMobject) {
    const points = other.points.slice(),
      colors = other.colors.slice(),
      widths = other.get_stroke_widths();
    const previous = this.get_stroke_widths();
    this.add_subpath(points);
    if (!points.length) return this;
    const offset = this.points.length - points.length;
    // The join may share the previous anchor, or introduce a null handle.
    // Preserve the left side's rows rather than resampling its profile.
    previous.length = Math.min(offset, previous.length);
    while (previous.length < offset)
      previous.push(previous.at(-1) ?? this.strokeWidthValue);
    for (let i = 0; i < points.length; i++) {
      this.points[offset + i] = [...at(points, i)];
      this.colors[offset + i] = [...at(colors, i)];
    }
    this.set_width_profile(previous.concat(widths));
    return this.set_subpath_range();
  }
  make_jagged(recurse = true) {
    for (const m of this.vectors(recurse)) m.change_anchor_mode("jagged");
    return this;
  }
  get_subpath_end_indices_from_points(p: readonly Vec3[]) {
    const ends: number[] = [];
    for (let i = 0; i + 2 < p.length; i += 2) {
      const a = at(p, i),
        h = at(p, i + 1),
        b = at(p, i + 2);
      if (
        sub(a, h).every((x) => x === 0) &&
        sub(h, b).some((x) => Math.abs(x) > 1e-4)
      )
        ends.push(i);
    }
    if (p.length) ends.push(p.length - 1);
    return ends;
  }
  private ranges() {
    const cached = subpathRanges.get(this.points);
    if (cached && cached.offsets.length === 2 * this.points.length)
      return cached;
    const ends = this.get_subpath_end_indices_from_points(this.points);
    const offsets = new Int32Array(2 * this.points.length);
    let start = 0;
    for (const end of ends) {
      for (let i = start; i <= end + 1 && i < this.points.length; i++) {
        offsets[2 * i] = i - start;
        offsets[2 * i + 1] = end - i;
      }
      start = end + 2;
    }
    const ranges = { ends, offsets };
    subpathRanges.set(this.points, ranges);
    return ranges;
  }
  set_subpath_range() {
    subpathRanges.delete(this.points);
    this.ranges();
    return this;
  }
  get_subpath_end_indices() {
    return this.ranges().ends.slice();
  }
  get_subpath_range(index = -1): [number, number] {
    const i = index < 0 ? index + this.points.length : index;
    if (!Number.isInteger(i) || i < 0 || i >= this.points.length)
      throw new RangeError("Invalid subpath index");
    const { offsets } = this.ranges();
    const back = offsets[2 * i],
      forward = offsets[2 * i + 1];
    if (back === undefined || forward === undefined)
      throw new RangeError("Missing subpath offsets");
    return [i - back, i + forward];
  }
  get_subpaths_from_points(points: readonly Vec3[]) {
    let start = 0;
    return this.get_subpath_end_indices_from_points(points).map((end) => {
      const p = points.slice(start, end + 1);
      start = end + 2;
      return p;
    });
  }
  get_subpaths() {
    return this.get_subpaths_from_points(this.points);
  }
  is_closed() {
    return this.consider_points_equal(
      at(this.points, this.get_subpath_range()[0]),
      this.get_end(),
    );
  }
  close_path(smooth = false) {
    if (this.is_closed()) return this;
    const p = at(this.points, this.get_subpath_range()[0]);
    return smooth ? this.add_smooth_curve_to(p) : this.add_line_to(p);
  }
  override rotate(
    angle: number,
    axis: Vec3 = OUT,
    about: Vec3 = this.get_center(),
  ) {
    super.rotate(angle, axis, about);
    for (const mob of this.vectors(true)) mob.refresh_unit_normal();
    return this;
  }
  ensure_positive_orientation(recurse = true) {
    for (const m of this.vectors(recurse))
      if (m.get_unit_normal()[2] < 0) m.reverse_points();
    return this;
  }
  protected override reverse_records() {
    for (const end of this.get_subpath_end_indices().slice(0, -1))
      this.points[end + 1] = at(this.points, end + 2);
    if (this.widthProfile)
      this.set_width_profile([...this.widthProfile].reverse());
    super.reverse_records();
    this.set_subpath_range();
  }
  get_points_without_null_curves(atol = 1e-9) {
    const result = [this.get_start()];
    for (const [a, h, b] of this.get_bezier_tuples()) {
      if (get_dist(h, a) > atol || get_dist(b, a) > atol) result.push(h, b);
    }
    return result;
  }

  get_num_curves() {
    return Math.floor(this.points.length / 2);
  }
  get_nth_curve_points(n: number) {
    if (!Number.isInteger(n) || n < 0 || n >= this.get_num_curves())
      throw new RangeError("Invalid curve index");
    return tuple(this.points, n);
  }
  get_nth_curve_function(n: number) {
    return bezier(this.get_nth_curve_points(n));
  }
  get_bezier_tuples_from_points(points: readonly Vec3[]) {
    return Array.from(
      { length: Math.max(0, Math.floor((points.length - 1) / 2)) },
      (_, i) => tuple(points, i),
    );
  }
  get_bezier_tuples() {
    return this.get_bezier_tuples_from_points(this.points);
  }
  get_anchors() {
    return this.points.filter((_, i) => i % 2 === 0);
  }
  get_start_anchors() {
    return this.get_anchors().slice(0, -1);
  }
  get_end_anchors() {
    return this.get_anchors().slice(1);
  }
  get_anchors_and_handles() {
    return [
      this.get_start_anchors(),
      this.points.filter((_, i) => i % 2),
      this.get_end_anchors(),
    ];
  }
  quick_point_from_proportion(alpha: number) {
    if (!this.get_num_curves()) return this.get_center();
    const [n, t] = integer_interpolate(0, this.get_num_curves(), alpha);
    return this.get_nth_curve_function(n)(t);
  }
  curve_and_prop_of_partial_point(alpha: number): [number, number] {
    if (alpha === 0) return [0, 0];
    const lengths = [0];
    let total = 0;
    for (const [a, h, b] of this.get_bezier_tuples()) {
      if (!this.consider_points_equal(a, h)) total += get_dist(a, b);
      lengths.push(total);
    }
    if (!total) return [lengths.length, 1];
    let i = 1;
    while (i < lengths.length - 1 && at(lengths, i) < alpha * total) i++;
    const start = at(lengths, i - 1) / total;
    return [i - 1, (alpha - start) / (at(lengths, i) / total - start)];
  }
  point_from_proportion(alpha: number) {
    if (alpha <= 0) return this.get_start();
    if (alpha >= 1) return this.get_end();
    if (!this.has_points()) return this.get_center();
    const [i, t] = this.curve_and_prop_of_partial_point(alpha);
    return this.get_nth_curve_function(i)(t);
  }
  get_arc_length(samples?: number) {
    const length = (p: Vec3[]) =>
      p.slice(1).reduce((s, x, i) => s + get_dist(x, at(p, i)), 0);
    if (samples !== undefined) {
      if (!Number.isSafeInteger(samples) || samples < 0 || samples > 1e6)
        throw new RangeError("Sample budget exceeded");
      return length(
        Array.from({ length: samples }, (_, i) =>
          this.quick_point_from_proportion(i / Math.max(1, samples - 1)),
        ),
      );
    }
    return interpolate(length(this.get_anchors()), length(this.points), 1 / 3);
  }
  set_anti_alias_width(width: number, recurse = true) {
    for (const m of this.vectors(recurse)) m.anti_alias_width = finite(width);
    return this;
  }
  override apply_depth_test(
    widthOrRecurse: number | boolean = 0,
    recurse = true,
  ) {
    super.apply_depth_test(
      typeof widthOrRecurse === "boolean" ? widthOrRecurse : recurse,
    );
    return this.set_anti_alias_width(
      typeof widthOrRecurse === "number" ? widthOrRecurse : 0,
    );
  }
  override deactivate_depth_test(
    widthOrRecurse: number | boolean = 1,
    recurse = true,
  ) {
    super.deactivate_depth_test(
      typeof widthOrRecurse === "boolean" ? widthOrRecurse : recurse,
    );
    return this.set_anti_alias_width(
      typeof widthOrRecurse === "number" ? widthOrRecurse : 1,
    );
  }
  get_flat_stroke() {
    return this.flat_stroke;
  }
  set_flat_stroke(value = true, recurse = true) {
    for (const m of this.vectors(recurse)) m.flat_stroke = value;
    return this;
  }
  // An explicit normal is valid only while the backing geometry is unchanged.
  // Keep a snapshot only for this uncommon path, including extension writes.
  private normalOverride?: { value: Vec3; points: readonly Vec3[] };
  refresh_unit_normal() {
    this.normalOverride = undefined;
    return this;
  }
  get_unit_normal(refresh = false): Vec3 {
    const previous = this.normalOverride;
    if (previous) {
      if (
        !refresh &&
        previous.points.length === this.points.length &&
        previous.points.every(([x, y, z], i) => {
          const p = at(this.points, i);
          return p[0] === x && p[1] === y && p[2] === z;
        })
      )
        return previous.value;
      this.refresh_unit_normal();
    }

    if (this.points.length < 3) return OUT;
    const area = this.get_area_vector();
    if (get_norm(area) > 0) return normalize(area);
    const [p, h, q] = tuple(this.points, 0);
    const a = normalize(sub(h, p)),
      b = normalize(sub(q, h));
    const normal = cross(a, b);
    if (get_norm(normal) >= 1e-6) return normalize(normal);
    const fallback = cross(cross(a, OUT), a);
    return get_norm(fallback) < 1e-6 ? DOWN : normalize(fallback);
  }
  get_area_vector() {
    let area = ORIGIN;
    for (const p of this.get_subpaths())
      for (let i = 0; i < p.length; i += 2)
        area = add(area, cross(at(p, i), at(p, i + 2 < p.length ? i + 2 : 0)));
    return mul(area, 0.5);
  }
  override align_points(other: Mobject) {
    if (!(other instanceof VMobject))
      throw new TypeError("Expected vector morph target");
    if (this.points.length === other.points.length) return this;
    function ordered(m: VMobject) {
      if (!m.has_points()) m.start_new_path(m.get_center());
      // Rank by control polygon length (not the anchor chord sampling metric).
      return m
        .get_subpaths()
        .map((path) => ({
          path,
          length: path.reduce(
            (sum, p, i) => (i ? sum + get_dist(p, at(path, i - 1)) : sum),
            0,
          ),
        }))
        .sort((x, y) => y.length - x.length)
        .map((s) => s.path);
    }
    function nth(paths: Vec3[][], index: number) {
      const first = at(paths, 0);
      return paths[index] ?? first.slice(0, -1).concat(first.slice().reverse());
    }
    const a = ordered(this),
      b = ordered(other);
    const left: Vec3[] = [],
      right: Vec3[] = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const x = nth(a, i),
        y = nth(b, i);
      const size = Math.max(x.length, y.length);
      if (left.length + size + (i ? 1 : 0) > 2000001)
        throw new RangeError("Aligned path exceeds curve budget");
      if (i) {
        left.push(at(left, left.length - 1));
        right.push(at(right, right.length - 1));
      }
      for (const p of this.insert_n_curves_to_point_list(
        (size - x.length) / 2,
        x,
      ))
        left.push(p);
      for (const p of this.insert_n_curves_to_point_list(
        (size - y.length) / 2,
        y,
      ))
        right.push(p);
    }
    this.set_points(left);
    other.set_points(right);
    return this;
  }
  insert_n_curves_to_point_list(n: number, points: readonly Vec3[]): Vec3[] {
    if (!Number.isSafeInteger(n) || n < 0 || n > 1e6)
      throw new RangeError("Curve insertion budget exceeded");
    if (n === 0) return points.slice();
    if (points.length % 2 === 0)
      throw new RangeError("Expected odd-length path");
    const curves = Array.from(
      { length: Math.floor(points.length / 2) },
      (_, i) => tuple(points, i),
    );
    const lengths = curves.map(([a, h, b]) =>
      get_dist(a, h) < this.tolerance_for_point_equality ? 0 : get_dist(a, b),
    );
    const total = lengths.reduce((s, x) => s + x, 0);
    if (!total)
      return [...Array.from({ length: 2 * n }, () => at(points, 0)), ...points];
    if (!Number.isFinite(total)) throw new RangeError("Nonfinite path length");
    // Rank incremental cuts by L/j, retaining earlier indices on ties.
    const candidates: { i: number; length: number }[] = [];
    lengths.forEach((l, i) => {
      const cap = Math.floor(((lengths.length + n) * l) / total);
      for (let j = 1; j <= cap; j++) candidates.push({ i, length: l / j });
    });
    candidates.sort((a, b) => b.length - a.length);
    const counts = curves.map(() => 1);
    for (const { i } of candidates.slice(0, n)) counts[i] = at(counts, i) + 1;
    const result: Vec3[] = [];
    curves.forEach(([a, h, b], i) => {
      const count = at(counts, i);
      for (let j = 0; j < count; j++) {
        const t = j / count;
        const left = add(a, mul(sub(h, a), t)),
          right = add(h, mul(sub(b, h), t));
        const tangent = sub(right, left),
          anchor = add(left, mul(tangent, t));
        result.push(anchor, add(anchor, mul(tangent, 1 / count)));
      }
    });
    result.push(at(points, -1));
    return result;
  }
  insert_n_curves(n: number, recurse = true) {
    for (const m of this.vectors(recurse))
      if (m.get_num_curves() > 0)
        m.set_points(m.insert_n_curves_to_point_list(n, m.points));
    return this;
  }
  pointwise_become_partial(source: VMobject, a: number, b: number) {
    if (a <= 0 && b >= 1) return this.set_points(source.points);
    const n = source.get_num_curves();
    if (!n) return this;
    const [lo, t] = integer_interpolate(0, n, a),
      [hi, s] = integer_interpolate(0, n, b);
    const p = source.points.slice();
    const first = partial_quadratic_bezier_points(
      source.get_nth_curve_points(lo),
      t,
      lo === hi ? s : 1,
    );
    p.fill(first[0], 0, 2 * lo);
    p.splice(2 * lo, 3, ...first);
    const last =
      hi === lo
        ? first
        : partial_quadratic_bezier_points(
            source.get_nth_curve_points(hi),
            0,
            s,
          );
    if (lo !== hi) p.splice(2 * hi, 3, ...last);
    p.fill(last[2], 2 * hi + 3);
    return this.set_points(p);
  }
  get_subcurve(a: number, b: number): this {
    return this.copy().pointwise_become_partial(this, a, b);
  }
}
export class VGroup extends VMobject {
  constructor(...objects: Mobject[]) {
    super();
    this.add(...objects);
    const first = objects[0];
    if (first instanceof VMobject) {
      this.set_fill(
        first.get_fill_color(),
        first.get_fill_opacity(),
        first.fill_border_width,
        undefined,
        false,
      );
      this.anti_alias_width = first.anti_alias_width;
      this.joint_roundness = first.joint_roundness;
      this.stroke_width_in_scene_units = first.stroke_width_in_scene_units;
    }
  }
}

// DashedVMobject retains the source topology in every partial path. In the
// Python implementation only the dash starts are rescaled, not the widths.
export interface DashOptions extends VectorStyle {
  num_dashes?: number;
  positive_space_ratio?: number;
}
export class DashedVMobject extends VMobject {
  constructor(
    source: VMobject,
    { num_dashes = 15, positive_space_ratio = 0.5, ...style }: DashOptions = {},
  ) {
    super(style);
    if (!(source instanceof VMobject))
      throw new TypeError("Dashes require vector geometry");
    if (
      !Number.isSafeInteger(num_dashes) ||
      num_dashes > 16384 ||
      !Number.isFinite(positive_space_ratio)
    )
      throw new RangeError("Invalid dash count or ratio");
    if (num_dashes > 0) {
      const records = source
        .get_family()
        .reduce((sum, m) => sum + 1 + m.get_num_points(), 0);
      if (records * num_dashes > 1_000_000)
        throw new RangeError("Dash copy budget exceeded");
      const step = 1 / num_dashes,
        width = step * positive_space_ratio,
        scale = 1 - step + width;
      if (!Number.isFinite(scale) || scale === 0)
        throw new RangeError("Singular dash interval");
      for (let i = 0; i < num_dashes; i++) {
        const start = (i * step) / scale;
        this.add(source.get_subcurve(start, start + width));
      }
    }
    // At the pin a zero-row stroke assignment leaves the container's default
    // RGBA unchanged. Its children still have the source path's colors.
    this.set_stroke(
      undefined,
      source.get_stroke_width(),
      undefined,
      source.stroke_behind,
      source.flat_stroke,
      false,
    );
    this.set_fill(
      source.get_fill_color(),
      source.get_fill_opacity(),
      source.fill_border_width,
      undefined,
      false,
    );
    this.set_shading(...source.get_shading(), false);
  }
}

export class VectorizedPoint extends VMobject {
  artificial_width: number;
  artificial_height: number;
  constructor(
    location: Vec3 = ORIGIN,
    {
      artificial_width = 1e-6,
      artificial_height = 1e-6,
      ...style
    }: VectorStyle & {
      artificial_width?: number;
      artificial_height?: number;
    } = {},
  ) {
    super({ color: BLACK, fill_opacity: 0, stroke_width: 0, ...style });
    this.artificial_width = artificial_width;
    this.artificial_height = artificial_height;
    this.set_location(location);
  }
  override get_width() {
    return this.artificial_width;
  }
  override get_height() {
    return this.artificial_height;
  }
  get_location(): Vec3 {
    return [...at(this.points, 0)];
  }
  override get_bounding_box_point(_direction?: Vec3) {
    return this.get_location();
  }
  set_location(point: Vec3) {
    return this.set_points([point]);
  }
}
export class CurvesAsSubmobjects extends VGroup {
  constructor(vmobject: VMobject) {
    super();
    for (const points of vmobject.get_bezier_tuples()) {
      this.add(new VMobject().set_points(points).match_style(vmobject));
    }
  }
}
