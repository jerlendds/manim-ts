import { color_gradient } from "../utils/color.js";
// CoordinateSystem and Axes from ManimGL. Coordinates are measured on the
// transformed axis shafts, not on an assumed origin or a fixed world scale.
import {
  NumberLine,
  full_range_specifier,
  rangeValues,
  type RangeSpecifier,
  type NumberLineOptions,
  type NumberLabelOptions,
} from "./number-line.js";
import {
  ParametricCurve,
  type ParametricCurveOptions,
  type SamplingRange,
} from "./functions.js";
import { Mobject, at } from "./mobject.js";
import { DotCloud, type DotOptions } from "./types/dot-cloud.js";
import { DashedLine, Line, Rectangle } from "./geometry.js";
import { VGroup, VMobject } from "./types/vector.js";
import {
  DR,
  rotate_vector,
  DOWN,
  UP,
  RIGHT,
  binary_search,
  angle_of_vector,
  normalize,
  transpose,
  inverse_interpolate,
  add,
  sub,
  mul,
  LEFT,
  ORIGIN,
  OUT,
  DL,
  UL,
  get_norm,
  type Vec3,
} from "../utils/math.js";
import { ParametricSurface, type SurfaceOptions } from "./types/surface.js";
import { Tex, type TexOptions, type TexOutlineProvider } from "./svg/tex.js";

import {
  GREY_A,
  FRAME_X_RADIUS,
  FRAME_Y_RADIUS,
  MED_SMALL_BUFF,
  BLUE_E,
  BLUE,
  GREEN,
  RED,
  BLACK,
} from "../constants.js";

export interface GuideOptions {
  line_func?: new (start: Vec3, end: Vec3) => Line;
  color?: string;
  stroke_width?: number;
}
export interface AxisLabelOptions extends TexOptions {
  buff?: number;
  ensure_on_screen?: boolean;
  signal?: AbortSignal;
}
export interface AxesOptions {
  tex_provider?: TexOutlineProvider;
  axis_config?: NumberLineOptions;
  x_axis_config?: NumberLineOptions;
  y_axis_config?: NumberLineOptions;
  height?: number;
  width?: number;
  unit_size?: number;
  num_sampled_graph_points_per_tick?: number;
}
export interface RiemannOptions {
  dx?: number;
  input_sample_type?: "left" | "right" | "center";
  stroke_width?: number;
  stroke_color?: string;
  fill_opacity?: number;
  colors?: readonly string[];
  negative_color?: string;
  stroke_background?: boolean;
  show_signed_area?: boolean;
}
export class RiemannRectangle extends Rectangle {
  positive = false;
}
function axisOptions(shared: NumberLineOptions, local: NumberLineOptions) {
  const result = { ...shared, ...local };
  if (shared.decimal_number_config && local.decimal_number_config)
    result.decimal_number_config = {
      ...shared.decimal_number_config,
      ...local.decimal_number_config,
    };
  if (shared.tip_config && local.tip_config)
    result.tip_config = { ...shared.tip_config, ...local.tip_config };
  return result;
}
type Coord = number | readonly number[];
function isPoint(p: Vec3 | readonly Vec3[]): p is Vec3 {
  return typeof p[0] === "number";
}
type CurveArgs = [
  fn: (x: number) => number,
  x_range?: RangeSpecifier,
  bind?: boolean,
  options?: Omit<ParametricCurveOptions, "t_range">,
];
type SurfaceArgs = [
  fn: (u: number, v: number) => number,
  options?: SurfaceOptions,
];
type Coordinates<D, T> = [D] extends [3] ? [T, T, T] : [T, T];

export abstract class CoordinateSystem extends VGroup {
  readonly dimension: 2 | 3 = 2;
  axis_labels?: VGroup;
  readonly x_range: SamplingRange;
  readonly y_range: SamplingRange;
  readonly num_sampled_graph_points_per_tick: number;
  constructor(
    x_range: RangeSpecifier = [-8, 8],
    y_range: RangeSpecifier = [-4, 4],
    num_sampled_graph_points_per_tick = 5,
    readonly tex_provider?: TexOutlineProvider,
  ) {
    super();
    if (
      !Number.isFinite(num_sampled_graph_points_per_tick) ||
      num_sampled_graph_points_per_tick <= 0
    )
      throw new RangeError("Invalid graph sample density");
    this.x_range = full_range_specifier(x_range);
    this.y_range = full_range_specifier(y_range);
    this.num_sampled_graph_points_per_tick = num_sampled_graph_points_per_tick;
  }
  abstract coords_to_point(x: number, y?: number, z?: number): Vec3;
  abstract point_to_coords(p: Vec3): readonly number[];
  abstract get_axes(): VGroup;
  abstract get_all_ranges(): readonly SamplingRange[];
  c2p(x: number, y = 0, z?: number) {
    return this.coords_to_point(x, y, z);
  }
  p2c(p: Vec3): readonly number[] {
    return this.point_to_coords(p);
  }
  get_origin() {
    return this.dimension === 3 ? this.c2p(0, 0, 0) : this.c2p(0, 0);
  }
  get_axis(index: number) {
    const item = this.get_axes().submobjects.at(index);
    if (!(item instanceof NumberLine)) throw new RangeError("Missing axis");
    return item;
  }
  get_x_axis() {
    return this.get_axis(0);
  }
  get_y_axis() {
    return this.get_axis(1);
  }
  get_z_axis() {
    return this.get_axis(2);
  }
  get_line_from_axis_to_point(
    index: number,
    point: Vec3,
    {
      line_func = DashedLine,
      color = GREY_A,
      stroke_width = 2,
      ...rest
    }: GuideOptions = {},
  ) {
    if (Object.keys(rest).length)
      throw new TypeError("Unsupported guide option");
    const line = new line_func(
      this.get_axis(index).get_projection(point),
      point,
    );
    return line.set_stroke(color, stroke_width);
  }
  get_v_line(point: Vec3, options?: GuideOptions) {
    return this.get_line_from_axis_to_point(0, point, options);
  }
  get_h_line(point: Vec3, options?: GuideOptions) {
    return this.get_line_from_axis_to_point(1, point, options);
  }
  protected async label_tex(
    text: string,
    options: TexOptions = {},
    signal?: AbortSignal,
  ) {
    if (!this.tex_provider)
      throw new Error("String labels require an Axes tex_provider");
    return Tex.create(text, this.tex_provider, options, signal);
  }
  async get_axis_label(
    text: string,
    axis: NumberLine,
    edge: Vec3,
    direction: Vec3,
    {
      buff = MED_SMALL_BUFF,
      ensure_on_screen = false,
      signal,
      ...options
    }: AxisLabelOptions = {},
  ) {
    const label = await this.label_tex(text, options, signal);
    label.next_to(axis.get_edge_center(edge), direction, buff);
    if (ensure_on_screen) label.shift_onto_screen(MED_SMALL_BUFF);
    return label;
  }
  get_x_axis_label(
    text: string,
    edge: Vec3 = RIGHT,
    direction: Vec3 = DL,
    options?: AxisLabelOptions,
  ) {
    return this.get_axis_label(
      text,
      this.get_x_axis(),
      edge,
      direction,
      options,
    );
  }
  get_y_axis_label(
    text: string,
    edge: Vec3 = UP,
    direction: Vec3 = DR,
    options?: AxisLabelOptions,
  ) {
    return this.get_axis_label(
      text,
      this.get_y_axis(),
      edge,
      direction,
      options,
    );
  }
  get_scatterplot(
    xs: readonly number[],
    ys: readonly number[],
    options: DotOptions = {},
  ) {
    if (xs.length !== ys.length)
      throw new RangeError("Coordinate arrays must have equal length");
    return new DotCloud(
      xs.map((x, i) => this.c2p(x, at(ys, i))),
      options,
    );
  }
  get_parametric_curve(
    fn: (t: number) => Vec3,
    options: ParametricCurveOptions = {},
  ) {
    const graph = new ParametricCurve((t) => {
      const [x, y, z] = fn(t);
      if (this.dimension === 3) return this.c2p(x, y, z);
      return this.c2p(x, y);
    }, options);
    graph.underlying_function = fn;
    return graph;
  }
  async get_axis_labels(
    x_label_tex = "x",
    y_label_tex = "y",
    options: AxisLabelOptions = {},
  ) {
    const x = await this.get_x_axis_label(x_label_tex, RIGHT, DL, options);
    const y = await this.get_y_axis_label(y_label_tex, UP, DR, options);
    this.axis_labels = new VGroup(x, y);
    return this.axis_labels;
  }
  // ThreeDAxes overrides the scalar plot with a surface in Python. Keep
  // the call signature and inferred result specific to the receiver.
  get_graph<D extends 2 | 3>(
    this: { readonly dimension: D },
    ...args: [D] extends [3] ? SurfaceArgs : CurveArgs
  ): [D] extends [3] ? ParametricSurface : ParametricCurve;
  get_graph(...args: SurfaceArgs | CurveArgs) {
    if (this.dimension === 3)
      return this.surface_graph(...(args as SurfaceArgs));
    return this.curve_graph(...(args as CurveArgs));
  }
  private curve_graph(
    fn: (x: number) => number,
    x_range: RangeSpecifier = this.x_range,
    bind = false,
    options: Omit<ParametricCurveOptions, "t_range"> = {},
  ) {
    const [a, b, step] = full_range_specifier(x_range);
    const graph = new ParametricCurve((t) => this.c2p(t, fn(t)), {
      ...options,
      t_range: [a, b, step / this.num_sampled_graph_points_per_tick],
    });
    graph.underlying_function = fn;
    graph.x_range = x_range;
    if (bind) this.bind_graph_to_func(graph, fn);
    return graph;
  }
  bind_graph_to_func(
    graph: VMobject,
    fn: (x: number) => number,
    jagged = false,
    get_discontinuities?: () => Iterable<number>,
  ) {
    const xs = this.get_x_axis().p2n(graph.get_points());
    graph.add_updater((m) => {
      if (!(m instanceof VMobject))
        throw new TypeError("Expected vector graph");
      if (get_discontinuities) {
        // The pin overwrites a fixed-length buffer: old break samples remain
        // on later updates and the highest x values are dropped.
        const candidates = xs.slice();
        for (const d of get_discontinuities()) {
          if (!Number.isFinite(d) || candidates.length - xs.length >= 32768)
            throw new RangeError("Invalid or excessive break samples");
          candidates.push(d - 1e-6, d + 1e-6);
        }
        candidates.sort((a, b) => a - b);
        for (const [i, value] of candidates.slice(0, xs.length).entries())
          xs[i] = value;
      }
      m.set_points_as_corners(xs.map((x) => this.c2p(x, fn(x))));
    });
    if (!jagged)
      graph.add_updater((m) => {
        if (!(m instanceof VMobject))
          throw new TypeError("Expected vector graph");
        m.make_smooth(true);
      });
    return graph;
  }
  input_to_graph_point(x: number, graph: VMobject): Vec3 | undefined {
    if (graph instanceof ParametricCurve && graph.underlying_function) {
      const y = graph.underlying_function(x);
      if (typeof y !== "number")
        throw new TypeError("Graph requires scalar underlying function");
      return this.c2p(x, y);
    }
    // FunctionGraph.function is not a Python underlying_function. Search the
    // transformed geometry, not the object's original callable.
    const alpha = binary_search(
      (t) => at(this.p2c(graph.quick_point_from_proportion(t)), 0),
      x,
      0,
      1,
    );
    return alpha === undefined
      ? undefined
      : graph.quick_point_from_proportion(alpha);
  }
  i2gp(x: number, graph: VMobject) {
    return this.input_to_graph_point(x, graph);
  }
  private graph_point(x: number, graph: VMobject) {
    const p = this.i2gp(x, graph);
    if (!p) throw new RangeError("Graph does not bracket the requested input");
    return p;
  }
  get_v_line_to_graph(
    x: number,
    graph: ParametricCurve,
    options?: GuideOptions,
  ) {
    return this.get_v_line(this.graph_point(x, graph), options);
  }
  get_h_line_to_graph(
    x: number,
    graph: ParametricCurve,
    options?: GuideOptions,
  ) {
    return this.get_h_line(this.graph_point(x, graph), options);
  }
  get_graph_label<T extends Mobject>(
    graph: ParametricCurve,
    label: T,
    x?: number,
    direction?: Vec3,
    buff?: number,
    color?: string,
  ): T;
  get_graph_label(
    graph: ParametricCurve,
    label?: string,
    x?: number,
    direction?: Vec3,
    buff?: number,
    color?: string,
  ): Promise<Tex>;
  get_graph_label(
    graph: ParametricCurve,
    label: string | Mobject = "f(x)",
    x?: number,
    _direction: Vec3 = RIGHT,
    buff = MED_SMALL_BUFF,
    color?: string,
  ) {
    const place = <T extends Mobject>(obj: T): T => {
      // At the pin an explicit color suppresses matching without repainting;
      // the upward tangent normal replaces the supplied direction.
      if (color === undefined) obj.match_color(graph);
      let sample = x;
      if (sample === undefined) {
        const maxX = FRAME_X_RADIUS - obj.get_width(),
          maxY = FRAME_Y_RADIUS - obj.get_height();
        const ticks = rangeValues(...this.x_range);
        sample =
          ticks.reverse().find((t) => {
            const [px, py] = this.graph_point(t, graph);
            return Math.abs(px) < maxX && Math.abs(py) < maxY;
          }) ?? this.x_range[1];
      }
      const point = this.graph_point(sample, graph);
      const normal = rotate_vector(
        RIGHT,
        this.angle_of_tangent(sample, graph) + Math.PI / 2,
      );
      obj.next_to(point, normal[1] < 0 ? mul(normal, -1) : normal, buff);
      return obj.shift_onto_screen();
    };
    return typeof label === "string"
      ? this.label_tex(label).then((t) => place(t))
      : place(label);
  }
  angle_of_tangent(x: number, graph: ParametricCurve, dx = 1e-8) {
    const p0 = this.graph_point(x, graph);
    const p1 = this.graph_point(x + dx, graph);
    return angle_of_vector(sub(p1, p0));
  }
  slope_of_tangent(x: number, graph: ParametricCurve, dx = 1e-8) {
    return Math.tan(this.angle_of_tangent(x, graph, dx));
  }
  get_tangent_line(
    x: number,
    graph: ParametricCurve,
    length = 5,
    line_func: new (start: Vec3, end: Vec3) => Line = Line,
  ) {
    const line = new line_func(LEFT, RIGHT);
    const width = line.get_width();
    if (width !== 0) line.scale(length / width);
    return line
      .rotate(this.angle_of_tangent(x, graph))
      .move_to(this.graph_point(x, graph));
  }
  get_area_under_graph(
    graph: ParametricCurve,
    x_range?: readonly [number, number],
    fill_color = BLUE,
    fill_opacity = 0.5,
  ) {
    if (!graph.x_range)
      throw new TypeError("Area requires a scalar graph with an x_range");
    const [left, right] = graph.x_range;
    const [a, b] = x_range ?? [
      this.get_x_axis().p2n(graph.get_start()),
      this.get_x_axis().p2n(graph.get_end()),
    ];
    if (!Number.isFinite(a) || !Number.isFinite(b) || b < a)
      throw new RangeError("Expected ordered finite bounds");
    // Upstream interprets bounds as curve fractions, not arc length.
    const area = graph.copy().clear_updaters();
    area.pointwise_become_partial(
      graph,
      inverse_interpolate(left, right, a),
      inverse_interpolate(left, right, b),
    );
    area
      .add_line_to(this.c2p(b, 0))
      .add_line_to(this.c2p(a, 0))
      .add_line_to(area.get_start());
    return area.set_stroke(undefined, 0).set_fill(fill_color, fill_opacity);
  }
  get_riemann_rectangles(
    graph: ParametricCurve,
    x_range: RangeSpecifier = [this.x_range[0], this.x_range[1]],
    {
      dx = this.x_range[2],
      input_sample_type = "left",
      stroke_width = 1,
      stroke_color = BLACK,
      fill_opacity = 1,
      colors = [BLUE, GREEN],
      negative_color = RED,
      stroke_background = true,
      show_signed_area,
      ...unknown
    }: RiemannOptions = {},
  ) {
    if (
      Object.keys(unknown).length ||
      !["left", "right", "center"].includes(input_sample_type)
    )
      throw new TypeError("Invalid Riemann options");
    if (!Number.isFinite(dx) || dx <= 0)
      throw new RangeError("Expected a finite positive dx");
    const [a, b, step = dx] = x_range;
    const xs = rangeValues(a, b + dx, step);
    const palette = color_gradient(colors, Math.max(0, xs.length - 1));
    const result = new VGroup();
    for (let i = 1; i < xs.length; i++) {
      const x0 = xs[i - 1],
        x1 = xs[i];
      if (x0 === undefined || x1 === undefined)
        throw new RangeError("Missing interval endpoint");
      const sample =
        input_sample_type === "left"
          ? x0
          : input_sample_type === "center"
            ? 0.5 * x0 + 0.5 * x1
            : x1;
      const height = sub(this.graph_point(sample, graph), this.c2p(sample, 0));
      const rect = new RiemannRectangle({
        width: this.get_x_axis().n2p(x1)[0] - this.get_x_axis().n2p(x0)[0],
        height: get_norm(height),
        fill_color: palette[i - 1],
        fill_opacity,
        stroke_width,
        stroke_color,
        stroke_behind: stroke_background,
      });
      rect.positive = height[1] > 0;
      rect.move_to(this.c2p(x0, 0), rect.positive ? DL : UL);
      // At this pin show_signed_area is accepted but never read.
      if (!rect.positive) rect.set_fill(negative_color);
      result.add(rect);
    }
    return result;
  }
  private surface_graph(
    fn: (u: number, v: number) => number,
    options: SurfaceOptions = {},
  ) {
    const surface = new ParametricSurface((u, v) => [u, v, fn(u, v)], {
      color: BLUE_E,
      opacity: 0.9,
      u_range: [this.x_range[0], this.x_range[1]],
      v_range: [this.y_range[0], this.y_range[1]],
      ...options,
    });
    const basis = (axis: NumberLine) => sub(axis.n2p(1), axis.n2p(0));
    surface.apply_matrix(
      transpose([
        basis(this.get_x_axis()),
        basis(this.get_y_axis()),
        basis(this.get_z_axis()),
      ]),
      ORIGIN,
    );
    return surface.shift(this.get_origin());
  }
}
export abstract class CartesianAxes extends CoordinateSystem {
  x_axis: NumberLine;
  y_axis: NumberLine;
  axes: VGroup;
  coordinate_labels?: VGroup;
  constructor(
    x_range: RangeSpecifier = [-8, 8],
    y_range: RangeSpecifier = [-4, 4],
    {
      tex_provider,
      axis_config = {},
      x_axis_config = {},
      y_axis_config = {},
      width,
      height,
      unit_size = 1,
      num_sampled_graph_points_per_tick = 5,
      ...unknown
    }: AxesOptions = {},
  ) {
    super(x_range, y_range, num_sampled_graph_points_per_tick, tex_provider);
    if (Object.keys(unknown).length)
      throw new TypeError("Unsupported Axes option");
    if ("unit_size" in axis_config)
      throw new TypeError(
        "Duplicate unit_size: supply it on Axes or individual axes",
      );
    const shared = { ...axis_config, unit_size };
    this.x_axis = this.create_axis(
      this.x_range,
      axisOptions(shared, x_axis_config),
      width,
    );
    this.y_axis = this.create_axis(
      this.y_range,
      axisOptions({ line_to_number_direction: LEFT, ...shared }, y_axis_config),
      height,
    );
    this.y_axis.rotate(Math.PI / 2, OUT, ORIGIN);
    this.axes = new VGroup(this.x_axis, this.y_axis);
    this.add(this.x_axis, this.y_axis).center();
  }
  override copy(deep = false): this {
    if (deep) return this.deepcopy();
    const clone = super.copy();
    const x = clone.submobjects[this.submobjects.indexOf(this.x_axis)];
    const y = clone.submobjects[this.submobjects.indexOf(this.y_axis)];
    if (!(x instanceof NumberLine && y instanceof NumberLine))
      throw new TypeError("Missing Axes children");
    clone.x_axis = x;
    clone.y_axis = y;
    clone.axes = new VGroup(x, y);
    const labels =
      this.coordinate_labels &&
      clone.submobjects[this.submobjects.indexOf(this.coordinate_labels)];
    if (labels instanceof VGroup) clone.coordinate_labels = labels;
    else if (this.coordinate_labels && x.numbers && y.numbers)
      clone.coordinate_labels = new VGroup(x.numbers, y.numbers);
    return clone;
  }
  create_axis(
    range: RangeSpecifier,
    config: NumberLineOptions,
    length?: number,
  ) {
    if (config.width !== undefined)
      throw new TypeError("Use Axes width and height");
    const axis = new NumberLine(range, { ...config, width: length });
    return axis.shift(mul(axis.n2p(0), -1));
  }
  get_axes() {
    return this.axes;
  }
  get_all_ranges() {
    return [this.x_range, this.y_range];
  }
  private project(x: Coord, y: Coord, z?: Coord): Vec3 | Vec3[] {
    const origin = this.x_axis.n2p(0);
    const axis =
      z === undefined || this.dimension === 2 ? undefined : this.get_z_axis();
    const component = (value: Coord, index: number) => {
      if (typeof value === "number") return value;
      const c = value[index];
      if (c === undefined) throw new RangeError("Missing coordinate");
      return c;
    };
    const one = (i: number) => {
      const xy = add(
        this.x_axis.n2p(component(x, i)),
        sub(this.y_axis.n2p(component(y, i)), origin),
      );
      return axis && z !== undefined
        ? add(xy, sub(axis.n2p(component(z, i)), origin))
        : xy;
    };
    let length: number | undefined;
    for (const value of [x, y, z]) {
      if (value === undefined || typeof value === "number") continue;
      if (length !== undefined && value.length !== length)
        throw new RangeError("Coordinate arrays must have equal length");
      length = value.length;
    }
    return length === undefined
      ? one(0)
      : Array.from({ length }, (_, i) => one(i));
  }
  coords_to_point(x: number, y?: number, z?: number): Vec3;
  coords_to_point(x: readonly number[], y?: Coord, z?: Coord): Vec3[];
  coords_to_point(x: number, y: readonly number[], z?: Coord): Vec3[];
  coords_to_point(x: number, y: number, z: readonly number[]): Vec3[];
  coords_to_point(x: Coord, y: Coord = 0, z?: Coord) {
    return this.project(x, y, z);
  }
  override c2p(x: number, y?: number, z?: number): Vec3;
  override c2p(x: readonly number[], y?: Coord, z?: Coord): Vec3[];
  override c2p(x: number, y: readonly number[], z?: Coord): Vec3[];
  override c2p(x: number, y: number, z: readonly number[]): Vec3[];
  override c2p(x: Coord, y: Coord = 0, z?: Coord) {
    if (typeof x !== "number") return this.coords_to_point(x, y, z);
    if (typeof y !== "number") return this.coords_to_point(x, y, z);
    return typeof z === "number" || z === undefined
      ? this.coords_to_point(x, y, z)
      : this.coords_to_point(x, y, z);
  }
  add_coordinate_labels(
    xs?: Iterable<number>,
    ys?: Iterable<number>,
    excluding: Iterable<number> = [0],
    options: NumberLabelOptions = {},
  ) {
    const skip = [...excluding];
    this.coordinate_labels = new VGroup(
      this.x_axis.add_numbers(xs, skip, options),
      this.y_axis.add_numbers(ys, skip, options),
    );
    this.coordinate_labels.draw_fills_together_if_disjoint();
    return this.coordinate_labels;
  }
}
export class Axes extends CartesianAxes {
  override copy(deep = false): this {
    if (deep) return this.deepcopy();
    const clone = super.copy();
    if (this.axis_labels && this.axis_labels.submobjects.length === 2)
      clone.axis_labels = this.axis_labels.copy();
    return clone;
  }
  point_to_coords<D extends 2 | 3>(
    this: { readonly dimension: D },
    p: Vec3,
  ): Coordinates<D, number>;
  point_to_coords<D extends 2 | 3>(
    this: { readonly dimension: D },
    p: readonly Vec3[],
  ): Coordinates<D, number[]>;
  point_to_coords(p: Vec3 | readonly Vec3[]) {
    const axes = this.get_axes().submobjects;
    if (isPoint(p)) return axes.map((_, i) => this.get_axis(i).p2n(p));
    return axes.map((_, i) => this.get_axis(i).p2n(p));
  }
  override p2c<D extends 2 | 3>(
    this: { readonly dimension: D },
    p: Vec3,
  ): Coordinates<D, number>;
  override p2c<D extends 2 | 3>(
    this: { readonly dimension: D },
    p: readonly Vec3[],
  ): Coordinates<D, number[]>;
  override p2c(p: Vec3 | readonly Vec3[]): number[] | number[][] {
    return isPoint(p) ? this.point_to_coords(p) : this.point_to_coords(p);
  }
}
export interface ThreeDAxesOptions extends AxesOptions {
  z_axis_config?: NumberLineOptions;
  z_normal?: Vec3;
  depth?: number;
}

export class ThreeDAxes extends Axes {
  override readonly dimension = 3;
  readonly z_range: SamplingRange;
  z_axis: NumberLine;
  constructor(
    x_range: RangeSpecifier = [-6, 6, 1],
    y_range: RangeSpecifier = [-5, 5, 1],
    z_range: RangeSpecifier = [-4, 4, 1],
    {
      z_axis_config = {},
      z_normal = DOWN,
      depth,
      ...options
    }: ThreeDAxesOptions = {},
  ) {
    super(x_range, y_range, options);
    this.z_range = full_range_specifier(z_range);
    // At the pin the top-level unit_size is merged into x and y only.
    this.z_axis = this.create_axis(
      this.z_range,
      axisOptions(options.axis_config ?? {}, z_axis_config),
      depth,
    );
    this.z_axis
      .rotate(-Math.PI / 2, UP, ORIGIN)
      .rotate(angle_of_vector(z_normal), OUT, ORIGIN)
      .shift(this.x_axis.n2p(0));
    this.axes.add(this.z_axis);
    this.add(this.z_axis);
  }
  override copy(deep = false): this {
    if (deep) return this.deepcopy();
    const clone = super.copy();
    const z = clone.submobjects[this.submobjects.indexOf(this.z_axis)];
    if (!(z instanceof NumberLine)) throw new TypeError("Missing z axis");
    clone.z_axis = z;
    clone.axes.add(z);
    const labels = this.axis_labels;
    if (labels?.submobjects.length === 3) {
      const copied = new VGroup();
      for (let i = 0; i < 3; i++) {
        const label = labels.submobjects[i];
        if (!label) throw new TypeError("Missing label");
        const child =
          clone.get_axis(i).submobjects[
            this.get_axis(i).submobjects.indexOf(label)
          ];
        if (!(child instanceof Tex))
          throw new TypeError("Missing copied axis label");
        copied.add(child);
      }
      clone.axis_labels = copied;
    }
    return clone;
  }
  override get_all_ranges() {
    return [this.x_range, this.y_range, this.z_range];
  }
  get_parametric_surface(
    fn: (u: number, v: number) => Vec3,
    options: SurfaceOptions = {},
  ) {
    // Unlike get_graph the pin stretches along *world* axes after rotation.
    const surface = new ParametricSurface(fn, {
      color: BLUE_E,
      opacity: 0.9,
      ...options,
    });
    for (let i = 0; i < 3; i++)
      surface.stretch(this.get_axis(i).get_unit_size(), i, ORIGIN);
    return surface.shift(this.get_origin());
  }
  async add_axis_labels(
    provider: TexOutlineProvider,
    x_tex = "x",
    y_tex = "y",
    z_tex = "z",
    font_size = 24,
    buff = 0.2,
    signal?: AbortSignal,
  ) {
    const labels: Tex[] = [];
    for (const text of [x_tex, y_tex, z_tex])
      labels.push(await Tex.create(text, provider, { font_size }, signal));
    signal?.throwIfAborted();
    const round = (x: number) =>
      x - Math.floor(x) === 0.5 ? 2 * Math.round((x - 0.5) / 2) : Math.round(x);
    labels.forEach((label, i) => {
      if (i === 2) label.rotate(Math.PI / 2, RIGHT);
      const axis = this.get_axis(i);
      const [x, y, z] = axis.get_vector();
      label.next_to(axis, normalize([round(x), round(y), round(z)]), buff);
    });
    labels.forEach((label, i) => this.get_axis(i).add(label));
    this.axis_labels = new VGroup(...labels);
  }
}
