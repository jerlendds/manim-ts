import {
  uniform_block_dtype,
  COMMON_UNIFORMS,
  Uniforms,
} from "../../renderer/shader-source.js";
import { record_dtype, StructuredArray } from "../../utils/structured-array.js";
import {
  type Style,
  checkKeys,
  resize,
  at,
  type RGBA,
  type Box,
  Mobject,
  AnimationBuilder,
  equalComponents,
} from "../mobject.js";
import { type Vec3, interpolate, sub, add, ORIGIN } from "../../utils/math.js";
import { PMobject } from "./point-cloud-mobject.js";

const dotLayout = uniform_block_dtype(
  ...COMMON_UNIFORMS,
  ["anti_alias_width", 1],
  ["glow_factor", 1],
);
const dotDataLayout = record_dtype(["point", 3], ["radius", 1], ["rgba", 4]);
export type DotOptions = Style & {
  shading?: Vec3;
  radius?: number;
  glow_factor?: number;
  anti_alias_width?: number;
};
export const DEFAULT_DOT_RADIUS = 0.05;
export const DEFAULT_GLOW_DOT_RADIUS = 0.2;
export const DEFAULT_GRID_HEIGHT = 6;
export const DEFAULT_BUFF_RATIO = 0.5;
export class DotCloud extends PMobject {
  override readonly shader_file: string = "true_dot.wgsl";
  override readonly verts_per_record: number = 6;
  protected static override readonly initialization = "manual" as const;
  protected override get uniform_layout() {
    return dotLayout;
  }
  override get_uniforms() {
    return super
      .get_uniforms()
      .set("anti_alias_width", this.anti_alias_width)
      .set("glow_factor", this.glow_factor);
  }
  protected override apply_specific_uniforms(u: Uniforms) {
    this.anti_alias_width = u.component("anti_alias_width");
    this.glow_factor = u.component("glow_factor");
  }
  private radii: number[] = [];
  private defaultRadius: number;
  glow_factor: number;
  anti_alias_width: number;
  constructor(points: readonly Vec3[] = [], options: DotOptions = {}) {
    checkKeys(options, [
      "radius",
      "color",
      "opacity",
      "depth_test",
      "is_fixed_in_frame",
      "z_index",
      "glow_factor",
      "shading",
      "texture_filter",
      "anti_alias_width",
    ]);
    super({
      shading: options.shading,
      texture_filter: options.texture_filter,
      depth_test: options.depth_test,
      z_index: options.z_index,
      is_fixed_in_frame: options.is_fixed_in_frame,
      color: options.color ?? "#888888",
      opacity: options.opacity ?? 1,
    });
    this.defaultRadius = Math.fround(options.radius ?? DEFAULT_DOT_RADIUS);
    this.glow_factor = options.glow_factor ?? 0;
    this.anti_alias_width = options.anti_alias_width ?? 2;
    this.initialize_mobject();
    this.set_points(points);
  }
  override get data_dtype() {
    return dotDataLayout;
  }
  override get_data() {
    const data = super.get_data();
    data.set("radius", this.radii);
    data.defaults[3] = this.defaultRadius;
    return data;
  }
  override set_data(data: StructuredArray) {
    super.set_data(data);
    this.radii = Array.from(data.column("radius"));
    return this;
  }
  override set_points(points: readonly Vec3[]) {
    this.defaultRadius = this.radii[0] ?? this.defaultRadius;
    this.radii = resize(this.radii, points.length, this.defaultRadius);
    return super.set_points(points);
  }
  override resize_points(length: number) {
    const radii = this.radii;
    super.resize_points(length);
    if (radii.length)
      this.radii = Array.from({ length }, (_, i) =>
        at(radii, i % radii.length),
      );
    return this;
  }
  override append_points(points: readonly Vec3[]) {
    return this.add_points(points);
  }
  protected override select_records(
    records: readonly (readonly [PMobject, number])[],
  ) {
    const radii = records.map(([m, i]) =>
      m instanceof DotCloud ? at(m.radii, i) : this.defaultRadius,
    );
    super.select_records(records);
    this.radii = radii;
  }
  override add_points(
    points: readonly Vec3[],
    colors?: readonly RGBA[],
    color?: string,
    opacity?: number,
  ) {
    const previous = this.radii;
    super.add_points(points, colors, color, opacity);
    this.radii = previous.concat(
      points.map(() => previous.at(-1) ?? this.defaultRadius),
    );
    return this;
  }
  *records() {
    for (const [i, p] of this.points.entries())
      yield { point: p, radius: at(this.radii, i), rgba: at(this.colors, i) };
  }
  protected override reverse_records() {
    super.reverse_records();
    this.radii.reverse();
  }
  to_grid(
    n_rows: number,
    n_cols: number,
    n_layers = 1,
    buff_ratio: number | null = null,
    h_buff_ratio = 1,
    v_buff_ratio = 1,
    d_buff_ratio = 1,
    height: number | null = DEFAULT_GRID_HEIGHT,
  ) {
    const dims = [n_cols, n_rows, n_layers] as const;
    const count = n_rows * n_cols * n_layers;
    if (
      !dims.every((n) => Number.isSafeInteger(n) && n > 0) ||
      count > 1_000_000
    )
      throw new RangeError("Expected 1 to 1,000,000 grid points");
    const ratios = [
      buff_ratio ?? h_buff_ratio,
      buff_ratio ?? v_buff_ratio,
      buff_ratio ?? d_buff_ratio,
    ] as const;
    if (
      !ratios.every(Number.isFinite) ||
      (height !== null && !Number.isFinite(height))
    )
      throw new RangeError("Nonfinite grid spacing or height");
    this.set_points(
      Array.from({ length: count }, (_, i): Vec3 => [
        i % n_cols,
        Math.floor(i / n_cols) % n_rows,
        Math.floor(i / (n_rows * n_cols)),
      ]),
    );
    // Do not include the radius in the spans between centers. The final
    // uniform height fit, in contrast, includes both outer radii.
    const radius = this.get_radius();
    this.set_radius(0);
    try {
      for (const dim of [0, 1, 2] as const)
        this.rescale_to_fit(
          2 * radius * (1 + ratios[dim]) * (dims[dim] - 1),
          dim,
          true,
        );
    } finally {
      this.set_radius(radius);
    }
    if (height !== null) this.set_height(height);
    return this.center();
  }
  get_radius() {
    if (!this.radii.length)
      throw new RangeError("Empty DotCloud has no maximum radius");
    return this.radii.reduce((a, b) => Math.max(a, b));
  }
  get_radii(): readonly number[] {
    return this.radii;
  }
  set_radius(r: number) {
    this.defaultRadius = Math.fround(r);
    this.radii = this.points.map(() => this.defaultRadius);
    return this.refresh_bounding_box();
  }
  set_radii(values: readonly number[]) {
    this.radii = this.points.map((_, i) => {
      const x = (i * (values.length - 1)) / Math.max(1, this.points.length - 1);
      return Math.fround(
        interpolate(at(values, Math.floor(x)), at(values, Math.ceil(x)), x % 1),
      );
    });
    return this.refresh_bounding_box();
  }
  scale_radii(factor: number) {
    return this.set_radii(this.radii.map((r) => r * factor));
  }
  make_3d(reflectiveness = 0.5, gloss = 0.1, shadow = 0.2) {
    return this.set_shading(reflectiveness, gloss, shadow).apply_depth_test();
  }
  set_glow_factor(g: number) {
    this.glow_factor = g;
    return this;
  }
  get_glow_factor() {
    return this.glow_factor;
  }
  override compute_bounding_box(): Box {
    const [a, c, b] = super.compute_bounding_box(),
      r = this.get_radius(),
      pad: Vec3 = [r, r, r];
    return [sub(a, pad), c, add(b, pad)];
  }
  override scale(factor: number, about?: Vec3, scale_radii = true) {
    super.scale(factor, about);
    return scale_radii ? this.scale_radii(factor) : this;
  }
  override copy(deep = false): this {
    if (deep) return this.deepcopy();
    const result = super.copy();
    result.radii = this.radii.slice();
    return result;
  }
  protected override copy_data(other: Mobject) {
    if (!(other instanceof DotCloud)) throw new TypeError("Expected DotCloud");
    super.copy_data(other);
    this.radii = other.radii.slice();
    this.defaultRadius = other.defaultRadius;
    this.glow_factor = other.glow_factor;
    this.anti_alias_width = other.anti_alias_width;
  }
  protected override same_interpolation_data(other: Mobject): boolean {
    return (
      other instanceof DotCloud &&
      super.same_interpolation_data(other) &&
      equalComponents(this.radii, other.radii)
    );
  }
  override interpolate(
    a: Mobject,
    b: Mobject,
    t: number,
    path_func?: import("../../utils/math.js").PathFunction,
  ) {
    if (!(a instanceof DotCloud && b instanceof DotCloud))
      throw new TypeError("Expected DotCloud endpoints");
    super.interpolate(a, b, t, path_func);
    if (!this.skip_data_interpolation)
      this.radii = a.radii.map((r, i) =>
        Math.fround(interpolate(r, at(b.radii, i), t)),
      );
    if (this.skip_uniform_interpolation) return this;
    this.glow_factor = interpolate(a.glow_factor, b.glow_factor, t);
    this.anti_alias_width = interpolate(
      a.anti_alias_width,
      b.anti_alias_width,
      t,
    );
    return this;
  }
}
export class TrueDot extends DotCloud {
  constructor(center: Vec3 = ORIGIN, options: DotOptions = {}) {
    super([center], options);
  }
}
export class GlowDots extends DotCloud {
  constructor(points: readonly Vec3[] = [], options: DotOptions = {}) {
    super(points, {
      color: "#FFFF00",
      radius: DEFAULT_GLOW_DOT_RADIUS,
      glow_factor: 2,
      ...options,
    });
  }
}
export class GlowDot extends GlowDots {
  constructor(center: Vec3 = ORIGIN, options: DotOptions = {}) {
    super([center], options);
  }
}

// Install the dot-specific builder operations here so the base Mobject never
// imports a subclass while its own class declaration is being evaluated.
declare module "../mobject.js" {
  interface AnimationBuilder {
    to_grid(...args: Parameters<DotCloud["to_grid"]>): this;
    set_radius(value: number): this;
  }
}
AnimationBuilder.prototype.to_grid = function (...args) {
  if (!(this.target instanceof DotCloud))
    throw new TypeError("Expected DotCloud");
  return this.invoke(this.target.to_grid, ...args);
};
AnimationBuilder.prototype.set_radius = function (value) {
  if (!(this.target instanceof DotCloud))
    throw new TypeError("Expected DotCloud");
  return this.invoke(this.target.set_radius, value);
};
