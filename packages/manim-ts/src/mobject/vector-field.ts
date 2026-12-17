// manimlib/mobject/vector_field.py (MIT)
import { numpyRandom } from "../utils/random.js";
import {
  type Vec3,
  add,
  sub,
  mul,
  midpoint,
  get_norm,
  normalize,
  linear,
} from "../utils/math.js";
import {
  FRAME_WIDTH,
  FRAME_HEIGHT,
  DEFAULT_MOBJECT_COLOR,
} from "../constants.js";
import {
  type ColorMap,
  get_color_map,
  get_colormap_list,
  rgb_gradient,
} from "../utils/color.js";
import { type Mobject } from "./mobject.js";
import { VMobject, VGroup, type VectorStyle } from "./types/vector.js";
import { type Axes, type ThreeDAxes } from "./axes.js";
import { rangeValues } from "./number-line.js";
import { ode_solution_points } from "../utils/ode.js";
import { VShowPassingFlash } from "../animation/indication.js";
type CS = Axes | ThreeDAxes;
export type FieldCoord = readonly [number, number] | Vec3;
export type FieldFunction = (
  coords: readonly FieldCoord[],
) => readonly FieldCoord[];
export type FlowFunction = (coords: FieldCoord) => FieldCoord;
type Pair = readonly [number, number];
function at<T>(values: readonly T[], index: number): T {
  const entry = values[index];
  if (entry === undefined)
    throw new RangeError("Missing vector field sample " + index);
  return entry;
}
function coord(row: readonly number[]): FieldCoord {
  if (!row.every(Number.isFinite) || (row.length !== 2 && row.length !== 3))
    throw new RangeError("Expected finite 2D or 3D field coordinates");
  return row.length === 2
    ? [at(row, 0), at(row, 1)]
    : [at(row, 0), at(row, 1), at(row, 2)];
}
function project(cs: CS, p: FieldCoord) {
  return cs.c2p(p[0], p[1], p[2]);
}
function product(axes: readonly number[][]) {
  const count = axes.reduce((n, a) => n * a.length, 1);
  if (count > 100000) throw new RangeError("Field grid exceeds 100000 samples");
  let result: number[][] = [[]];
  for (const axis of axes)
    result = result.flatMap((p) => axis.map((x) => [...p, x]));
  return result.map(coord);
}
export function get_sample_coords(cs: CS, density = 1) {
  return product(
    cs
      .get_all_ranges()
      .map(([a, b, step]) =>
        rangeValues(a, b + step / density, step / density),
      ),
  );
}
export function vectorize(
  fn: (x: number, y: number, z?: number) => FieldCoord,
): FieldFunction {
  return (points) =>
    points.map((p) => (p.length === 2 ? fn(p[0], p[1]) : fn(p[0], p[1], p[2])));
}
export function get_vectorized_rgb_gradient_function(
  min: number,
  max: number,
  color_map: string,
) {
  const palette = get_colormap_list(color_map);
  return (values: readonly number[]) =>
    values.map((v) => rgb_gradient(palette, (v - min) / (max - min)));
}
export function get_rgb_gradient_function(
  min: number,
  max: number,
  color_map: string,
) {
  const many = get_vectorized_rgb_gradient_function(min, max, color_map);
  return (value: number) => at(many([value]), 0);
}
export function move_along_vector_field<T extends Mobject>(
  m: T,
  func: (p: Vec3) => Vec3,
) {
  return m.add_updater((mob, dt) => mob.shift(mul(func(mob.get_center()), dt)));
}
export function move_submobjects_along_vector_field<T extends Mobject>(
  m: T,
  func: (p: Vec3) => Vec3,
) {
  return m.add_updater((mob, dt) => {
    for (const child of mob) {
      const p = child.get_center();
      if (Math.abs(p[0]) < FRAME_WIDTH && Math.abs(p[1]) < FRAME_HEIGHT)
        child.shift(mul(func(p), dt));
    }
  });
}
export function move_points_along_vector_field<T extends Mobject>(
  m: T,
  func: (x: number, y: number, z?: number) => FieldCoord,
  cs: CS,
) {
  const origin = cs.get_origin();
  const evaluate = (q: FieldCoord) =>
    q.length === 2 ? func(q[0], q[1]) : func(q[0], q[1], q[2]);
  return m.add_updater((mob, dt) =>
    mob.apply_function((p) =>
      add(p, mul(sub(project(cs, evaluate(cs.p2c(p))), origin), dt)),
    ),
  );
}
export interface VectorFieldOptions extends Omit<VectorStyle, "stroke_width"> {
  sample_coords?: readonly FieldCoord[];
  density?: number;
  magnitude_range?: Pair;
  color_map_name?: string;
  color_map?: ColorMap;
  stroke_width?: number;
  tip_width_ratio?: number;
  tip_len_to_width?: number;
  max_vect_len?: number;
  max_vect_len_to_step_size?: number;
  norm_to_opacity_func?: (magnitudes: readonly number[]) => readonly number[];
}
export class VectorField extends VMobject {
  protected static override readonly initialization = "manual" as const;
  sample_coords: readonly FieldCoord[];
  sample_points: Vec3[];
  base_stroke_width_array: number[] = [];
  stroke_width: number;
  tip_width_ratio: number;
  tip_len_to_width: number;
  max_displayed_vect_len: number;
  magnitude_range: Pair;
  color_map?: ColorMap;
  norm_to_opacity_func?: VectorFieldOptions["norm_to_opacity_func"];
  constructor(
    public func: FieldFunction,
    readonly coordinate_system: CS,
    {
      sample_coords,
      density = 2,
      magnitude_range,
      color,
      color_map_name = "3b1b_colormap",
      color_map,
      stroke_opacity = 1,
      stroke_width = 3,
      tip_width_ratio = 4,
      tip_len_to_width = 0.01,
      max_vect_len,
      max_vect_len_to_step_size = 0.8,
      flat_stroke = false,
      norm_to_opacity_func,
      ...style
    }: VectorFieldOptions = {},
  ) {
    super({ ...style, stroke_opacity, flat_stroke });
    this.sample_coords =
      sample_coords ?? get_sample_coords(coordinate_system, density);
    if (!this.sample_coords.length || this.sample_coords.length > 100000)
      throw new RangeError("Expected 1–100000 samples");
    this.sample_points = this.sample_coords.map((p) =>
      project(coordinate_system, p),
    );
    this.stroke_width = stroke_width;
    this.tip_width_ratio = tip_width_ratio;
    this.tip_len_to_width = tip_len_to_width;
    this.norm_to_opacity_func = norm_to_opacity_func;
    this.max_displayed_vect_len =
      max_vect_len === undefined
        ? max_vect_len_to_step_size *
          get_norm(sub(at(this.sample_points, 1), at(this.sample_points, 0)))
        : max_vect_len * coordinate_system.x_axis.get_unit_size();
    if (!(this.max_displayed_vect_len > 0))
      throw new RangeError("Expected a positive maximum vector length");
    this.magnitude_range = magnitude_range ?? [
      0,
      func(this.sample_coords).reduce(
        (max, p) => Math.max(max, Math.hypot(...p)),
        0,
      ),
    ];
    if (color === undefined)
      this.color_map = color_map ?? get_color_map(color_map_name);
    this.init_base_stroke_width_array(this.sample_coords.length);
    this.initialize_mobject();
    this.set_stroke(color, stroke_width);
    this.update_vectors();
  }
  override init_points() {
    this.set_points(
      Array.from({ length: 8 * this.sample_coords.length - 1 }, (): Vec3 => [
        0, 0, 0,
      ]),
    );
  }
  get_sample_points(
    center: Vec3,
    width: number,
    height: number,
    depth: number,
    x_density: number,
    y_density: number,
    z_density: number,
  ) {
    return product(
      [width, height, depth].map((length, i) => {
        const step = 1 / at([x_density, y_density, z_density], i);
        const radius = step * Math.trunc(length / 2 / step);
        return rangeValues(
          at(center, i) - radius,
          at(center, i) + radius + step,
          step,
        );
      }),
    );
  }
  init_base_stroke_width_array(n: number) {
    const ratio = this.tip_width_ratio;
    const widths = [1, 1, 1, 1, ratio, ratio * 0.5, 0, 0];
    this.base_stroke_width_array = Array.from({ length: 8 * n - 1 }, (_, i) =>
      at(widths, i % 8),
    );
  }
  set_sample_coords(coords: readonly FieldCoord[]) {
    this.sample_coords = coords;
    return this;
  }
  override set_stroke(
    ...[color, width, opacity, behind, flat, recurse]: Parameters<
      VMobject["set_stroke"]
    >
  ) {
    if (width !== undefined && typeof width !== "number")
      throw new TypeError("VectorField requires a scalar stroke width");
    super.set_stroke(color, undefined, opacity, behind, flat, recurse);
    if (width !== undefined) this.set_stroke_width(width);
    return this;
  }
  set_stroke_width(width: number) {
    if (this.get_num_points()) {
      this.stroke_width = width;
      super.set_stroke(
        undefined,
        this.base_stroke_width_array.map((w) => w * width),
      );
    }
    return this;
  }
  update_sample_points() {
    this.sample_points = this.sample_coords.map((p) =>
      project(this.coordinate_system, p),
    );
  }
  update_vectors() {
    const outputs = this.func(this.sample_coords),
      n = outputs.length;
    if (
      n !== this.sample_coords.length ||
      n !== this.sample_points.length ||
      8 * n - 1 !== this.base_stroke_width_array.length
    )
      throw new RangeError("Field sample shape mismatch");
    const origin = this.coordinate_system.get_origin();
    const max = this.max_displayed_vect_len,
      tip = this.tip_len_to_width * this.tip_width_ratio * this.stroke_width;
    const points: Vec3[] = [],
      widths: number[] = [],
      norms: number[] = [];
    outputs.forEach((p, i) => {
      const v = sub(project(this.coordinate_system, p), origin);
      const length = get_norm(v),
        unit = normalize(v),
        norm = Math.hypot(...p);
      const drawn = Number.isFinite(max)
        ? max * Math.tanh(length / max)
        : length;
      const start = at(this.sample_points, i),
        head = add(start, mul(unit, Math.max(0, drawn - tip))),
        end = add(start, mul(unit, drawn));
      points.push(
        start,
        midpoint(start, head),
        head,
        head,
        head,
        midpoint(head, end),
        end,
      );
      if (i < n - 1) points.push(end);
      const scale = tip === 0 ? 1 : Math.max(0, Math.min(1, drawn / tip));
      while (widths.length < points.length) {
        widths.push(
          scale *
            this.stroke_width *
            at(this.base_stroke_width_array, widths.length),
        );
        norms.push(norm);
      }
    });
    const [lo, hi] = this.magnitude_range;
    const rgb = this.color_map?.(
      norms.map((v) => (hi === lo ? 0 : (v - lo) / (hi - lo))),
    );
    const opacity = this.norm_to_opacity_func?.(norms);
    if (
      (rgb && rgb.length !== points.length) ||
      (opacity && opacity.length !== points.length)
    )
      throw new RangeError("Field style output shape mismatch");
    this.set_points(points);
    super.set_stroke(undefined, widths);
    if (rgb || opacity)
      this.set_stroke_rgba(
        points.map((_, i) => {
          const previous = this.get_stroke_rgba(i),
            color = rgb ? at(rgb, i) : previous;
          return [
            color[0],
            color[1],
            color[2],
            opacity ? at(opacity, i) : previous[3],
          ];
        }),
      );
    return this;
  }
}
export class TimeVaryingVectorField extends VectorField {
  time = 0;
  constructor(
    readonly time_func: (
      points: readonly FieldCoord[],
      t: number,
    ) => readonly FieldCoord[],
    cs: CS,
    options: VectorFieldOptions = {},
  ) {
    super((points) => time_func(points, 0), cs, options);
    this.func = (points) => this.time_func(points, this.time);
    this.add_updater((m, dt) => {
      if (m instanceof TimeVaryingVectorField) m.increment_time(dt);
    });
    this.add_updater((m) => {
      if (m instanceof TimeVaryingVectorField) m.update_vectors();
    });
  }
  override copy(deep = false): this {
    if (deep) return this.deepcopy();
    const result = super.copy();
    result.func = (points) => result.time_func(points, result.time);
    return result;
  }
  increment_time(dt: number) {
    this.time += dt;
  }
}

export interface StreamOptions {
  density?: number;
  n_repeats?: number;
  noise_factor?: number;
  solution_time?: number;
  dt?: number;
  arc_len?: number;
  max_time_steps?: number;
  n_samples_per_line?: number;
  cutoff_norm?: number;
  stroke_width?: number;
  stroke_color?: string;
  stroke_opacity?: number;
  color_by_magnitude?: boolean;
  magnitude_range?: Pair;
  taper_stroke_width?: boolean;
  color_map?: string;
  random?: () => number;
}
export class StreamLine extends VMobject {
  anim?: VShowPassingFlash;
  time = 0;
  constructor(public virtual_time: number) {
    super();
  }
  override copy(deep = false): this {
    if (deep) return this.deepcopy();
    const result = super.copy();
    result.anim = undefined;
    return result;
  }
}
export class StreamLines extends VGroup {
  density: number;
  n_repeats: number;
  noise_factor?: number;
  solution_time: number;
  dt: number;
  arc_len: number;
  max_time_steps: number;
  n_samples_per_line: number;
  cutoff_norm: number;
  stroke_width: number;
  stroke_color: string;
  stroke_opacity: number;
  color_by_magnitude: boolean;
  magnitude_range: Pair;
  taper_stroke_width: boolean;
  color_map: string;
  private readonly random: () => number;
  constructor(
    public func: FlowFunction,
    readonly coordinate_system: CS,
    {
      density = 1,
      n_repeats = 1,
      noise_factor,
      solution_time = 3,
      dt = 0.05,
      arc_len = 3,
      max_time_steps = 200,
      n_samples_per_line = 10,
      cutoff_norm = 15,
      stroke_width = 1,
      stroke_color = DEFAULT_MOBJECT_COLOR,
      stroke_opacity = 1,
      color_by_magnitude = true,
      magnitude_range = [0, 2],
      taper_stroke_width = false,
      color_map = "3b1b_colormap",
      random = numpyRandom,
      ...rest
    }: StreamOptions = {},
  ) {
    super();
    if (Object.keys(rest).length)
      throw new TypeError("Unsupported stream line option");
    this.density = density;
    this.n_repeats = n_repeats;
    this.noise_factor = noise_factor;
    this.solution_time = solution_time;
    this.dt = dt;
    // Stored, but not consumed by draw_lines at the reference pin.
    this.arc_len = arc_len;
    this.max_time_steps = max_time_steps;
    this.n_samples_per_line = n_samples_per_line;
    this.cutoff_norm = cutoff_norm;
    this.stroke_width = stroke_width;
    this.stroke_color = stroke_color;
    this.stroke_opacity = stroke_opacity;
    this.color_by_magnitude = color_by_magnitude;
    this.magnitude_range = magnitude_range;
    this.taper_stroke_width = taper_stroke_width;
    this.color_map = color_map;
    this.random = random;
    this.draw_lines();
    this.init_style();
  }
  point_func(points: readonly Vec3[]) {
    const cs = this.coordinate_system,
      origin = cs.get_origin();
    return points.map((p) => sub(project(cs, this.func(cs.p2c(p))), origin));
  }
  draw_lines() {
    const seeds = this.get_sample_coords();
    if (seeds.length * Math.ceil(this.solution_time / this.dt) > 1_000_000)
      throw new RangeError("Streamline budget exceeds one million anchors");
    const lines = seeds.map((seed) => {
      const path = ode_solution_points(
        (y) => this.func(coord(y)),
        seed,
        this.solution_time,
        this.dt,
      );
      return new StreamLine(this.solution_time).set_points_smoothly(
        path.map((q) => project(this.coordinate_system, coord(q))),
      );
    });
    this.set_submobjects(lines);
  }
  get_sample_coords() {
    const samples = get_sample_coords(this.coordinate_system, this.density);
    const noise =
      this.noise_factor ??
      (this.coordinate_system.x_axis.get_unit_size() * 0.5) / this.density;
    if (
      !Number.isSafeInteger(this.n_repeats) ||
      this.n_repeats < 0 ||
      samples.length * this.n_repeats > 100000
    )
      throw new RangeError("Invalid streamline count");
    const coords: FieldCoord[] = [];
    for (let i = 0; i < this.n_repeats; i++)
      for (const sample of samples)
        coords.push(coord(sample.map((v) => v + noise * this.random())));
    return coords;
  }
  init_style() {
    if (this.color_by_magnitude) {
      const colors = get_vectorized_rgb_gradient_function(
        ...this.magnitude_range,
        this.color_map,
      );
      for (const line of this.submobjects) {
        if (!(line instanceof VMobject))
          throw new TypeError("Expected a vector curve");
        const values = line
          .get_points()
          .map((p) => Math.hypot(...this.func(this.coordinate_system.p2c(p))));
        line.set_stroke_rgba(
          colors(values).map(([r, g, b]) => [r, g, b, this.stroke_opacity]),
        );
      }
    } else this.set_stroke(this.stroke_color, undefined, this.stroke_opacity);
    this.set_stroke(
      undefined,
      this.taper_stroke_width ? [0, this.stroke_width, 0] : this.stroke_width,
    );
  }
}
export interface AnimatedStreamOptions {
  lag_range?: number;
  rate_multiple?: number;
  line_anim_config?: Omit<
    NonNullable<ConstructorParameters<typeof VShowPassingFlash>[1]>,
    "run_time"
  >;
  random?: () => number;
}
export class AnimatedStreamLines extends VGroup {
  constructor(
    public stream_lines: StreamLines,
    {
      lag_range = 4,
      rate_multiple = 1,
      line_anim_config = { rate_func: linear, time_width: 1 },
      random = numpyRandom,
      ...rest
    }: AnimatedStreamOptions = {},
  ) {
    super();
    if (Object.keys(rest).length)
      throw new TypeError("Unsupported stream animation option");
    if (!(rate_multiple > 0))
      throw new RangeError("Expected positive stream rate");
    for (const line of stream_lines) {
      if (!(line instanceof StreamLine))
        throw new TypeError("Expected StreamLine");
      line.anim = new VShowPassingFlash(line, {
        ...line_anim_config,
        run_time: line.virtual_time / rate_multiple,
      });
      line.anim.begin();
      line.time = -lag_range * random();
      this.add(line);
    }
    // The original update override advances each line once. Using a dt-aware
    // updater here would subdivide skipped frames and change its clock.
    this.update();
  }
  override copy(deep = false): this {
    if (deep) return this.deepcopy();
    const result = super.copy();
    result.stream_lines = this.stream_lines.copy();
    result.set_submobjects(result.stream_lines.submobjects);
    this.submobjects.forEach((source, i) => {
      const line = result.submobjects[i];
      if (!(
        source instanceof StreamLine &&
        line instanceof StreamLine &&
        source.anim
      ))
        throw new TypeError("Missing stream source");
      // Rebuild the flash from the original, untapered width records. Never
      // reuse an animation whose mobject still points at the source family.
      line.set_stroke(
        undefined,
        source.anim.starting_mobject instanceof VMobject
          ? source.anim.starting_mobject.get_stroke_widths()
          : source.get_stroke_widths(),
      );
      line.anim = new VShowPassingFlash(line, {
        ...source.anim.options,
        time_width: source.anim.time_width,
        taper_width: source.anim.taper_width,
        run_time: source.anim.run_time,
      });
      line.anim.begin();
    });
    return result.update();
  }
  override is_changing() {
    return true;
  }
  override update(dt = 0) {
    for (const line of this.submobjects) {
      if (!(line instanceof StreamLine) || !line.anim)
        throw new TypeError("Missing streamline animation");
      line.time += dt;
      const duration = line.anim.run_time;
      line.anim.update((Math.max(line.time, 0) % duration) / duration);
    }
    return this;
  }
}
