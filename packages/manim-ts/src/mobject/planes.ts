// ManimGL coordinate_systems.py: NumberPlane and ComplexPlane (MIT).
import { Axes, type AxesOptions } from "./axes.js";
import { BLUE_D, DEFAULT_MOBJECT_COLOR, SMALL_BUFF } from "../constants.js";
import { Line, Arrow, type ArrowOptions } from "./geometry.js";
import { DL, sub, type Vec3 } from "../utils/math.js";
import type { ComplexValue } from "./mobject.js";
import {
  NumberLine,
  rangeValues,
  type RangeSpecifier,
  type NumberLabelOptions,
} from "./number-line.js";
import { VMobject, VGroup } from "./types/vector.js";

export interface GridStyle {
  stroke_color?: string;
  stroke_width?: number;
  stroke_opacity?: number;
}
export interface PlaneOptions extends AxesOptions {
  background_line_style?: GridStyle;
  faded_line_style?: GridStyle;
  faded_line_ratio?: number;
  make_smooth_after_applying_functions?: boolean;
}
function paint(
  group: VGroup,
  { stroke_color, stroke_width, stroke_opacity, ...unknown }: GridStyle,
) {
  if (Object.keys(unknown).length)
    throw new TypeError("Unsupported grid style");
  group.set_stroke(stroke_color, stroke_width, stroke_opacity);
}

export class NumberPlane extends Axes {
  readonly background_line_style: GridStyle;
  readonly faded_line_style: GridStyle;
  readonly faded_line_ratio: number;
  background_lines = new VGroup();
  faded_lines = new VGroup();
  constructor(
    x_range: RangeSpecifier = [-8, 8, 1],
    y_range: RangeSpecifier = [-4, 4, 1],
    {
      background_line_style = {
        stroke_color: BLUE_D,
        stroke_width: 2,
        stroke_opacity: 1,
      },
      faded_line_style = { stroke_width: 1, stroke_opacity: 0.25 },
      faded_line_ratio = 4,
      make_smooth_after_applying_functions = true,
      axis_config,
      ...options
    }: PlaneOptions = {},
  ) {
    super(x_range, y_range, {
      ...options,
      axis_config: {
        stroke_color: DEFAULT_MOBJECT_COLOR,
        stroke_width: 2,
        include_ticks: false,
        include_tip: false,
        line_to_number_buff: SMALL_BUFF,
        line_to_number_direction: DL,
        ...axis_config,
      },
    });
    if (!Number.isSafeInteger(faded_line_ratio) || faded_line_ratio < 0)
      throw new RangeError("Expected nonnegative integer grid density");
    this.faded_line_ratio = faded_line_ratio;
    this.make_smooth_after_applying_functions =
      make_smooth_after_applying_functions;
    this.background_line_style = { ...background_line_style };
    this.faded_line_style = { ...faded_line_style };
    this.init_background_lines();
  }
  init_background_lines() {
    const { background_line_style } = this;
    if (this.faded_line_style.stroke_color === undefined) {
      if (!background_line_style.stroke_color)
        throw new TypeError("Missing inherited stroke_color");
      this.faded_line_style.stroke_color = background_line_style.stroke_color;
    }
    [this.background_lines, this.faded_lines] = this.get_lines();
    paint(this.background_lines, this.background_line_style);
    paint(this.faded_lines, this.faded_line_style);
    this.add_to_back(this.faded_lines, this.background_lines);
  }
  override copy(deep = false): this {
    if (deep) return this.deepcopy();
    const result = super.copy();
    const layer = (group: VGroup) => {
      const item = result.submobjects[this.submobjects.indexOf(group)];
      if (!(item instanceof VGroup)) throw new TypeError("Missing grid layer");
      return item;
    };
    result.background_lines = layer(this.background_lines);
    result.faded_lines = layer(this.faded_lines);
    return result;
  }
  get_lines_parallel_to_axis(
    axis1: NumberLine,
    axis2: NumberLine,
  ): [VGroup, VGroup] {
    const major = new VGroup(),
      minor = new VGroup();
    const density = 1 + this.faded_line_ratio,
      step = (1 / density) * axis2.x_step;
    const line = new Line(axis1.get_start(), axis1.get_end());
    for (const [i, x] of rangeValues(
      axis2.x_min,
      axis2.x_max + step,
      step,
    ).entries()) {
      if (Math.abs(x) < 1e-8) continue;
      (i % density === 0 ? major : minor).add(
        line.copy().shift(sub(axis2.n2p(x), axis2.n2p(0))),
      );
    }
    return [major, minor];
  }
  get_lines(): [VGroup, VGroup] {
    const [major, minor] = this.get_lines_parallel_to_axis(
      this.x_axis,
      this.y_axis,
    );
    const [ym, yn] = this.get_lines_parallel_to_axis(this.y_axis, this.x_axis);
    major.add(...ym.submobjects);
    minor.add(...yn.submobjects);
    ym.clear();
    yn.clear();
    return [major, minor];
  }
  get_x_unit_size() {
    return this.x_axis.get_unit_size();
  }
  // Intentional: the pinned y accessor also reads x, even for unequal scales.
  get_y_unit_size() {
    return this.x_axis.get_unit_size();
  }
  get_vector(coords: readonly [number, number], options: ArrowOptions = {}) {
    return new Arrow(this.c2p(0, 0), this.c2p(...coords), {
      ...options,
      buff: 0,
    });
  }
  prepare_for_nonlinear_transform(num_inserted_curves = 50) {
    const members = this.family_members_with_points();
    if (
      !Number.isSafeInteger(num_inserted_curves) ||
      num_inserted_curves < 0 ||
      members.length * num_inserted_curves > 1e6
    )
      throw new RangeError("Plane subdivision budget exceeded");
    for (const m of members) {
      if (!(m instanceof VMobject))
        throw new TypeError("Expected vector geometry");
      const extra = num_inserted_curves - m.get_num_curves();
      if (extra > 0) m.insert_n_curves(extra);
      m.make_smooth_after_applying_functions = true;
    }
    return this;
  }
}

type Scalar = number | ComplexValue;
function parts(z: Scalar): ComplexValue {
  return typeof z === "number" ? { real: z, imag: 0 } : z;
}
function isBatch(z: Scalar | readonly Scalar[]): z is readonly Scalar[] {
  return Array.isArray(z);
}
export class ComplexPlane extends NumberPlane {
  number_to_point(z: Scalar): Vec3;
  number_to_point(z: readonly Scalar[]): Vec3[];
  number_to_point(z: Scalar | readonly Scalar[]): Vec3 | Vec3[] {
    if (isBatch(z)) return z.map((v) => this.number_to_point(v));
    const { real, imag } = parts(z);
    return this.coords_to_point(real, imag);
  }
  n2p(z: Scalar): Vec3;
  n2p(z: readonly Scalar[]): Vec3[];
  n2p(z: Scalar | readonly Scalar[]) {
    return isBatch(z) ? this.number_to_point(z) : this.number_to_point(z);
  }
  point_to_number(p: Vec3): ComplexValue {
    const [real, imag] = this.point_to_coords(p);
    return { real, imag };
  }
  p2n(p: Vec3) {
    return this.point_to_number(p);
  }
  get_unit_size() {
    return this.x_axis.get_unit_size();
  }
  get_default_coordinate_values(_skip_first = true): Scalar[] {
    // Both tick lists are sliced regardless of skip_first at this pin.
    return [
      ...this.x_axis.get_tick_range().slice(1),
      ...this.y_axis
        .get_tick_range()
        .slice(1)
        .filter((y) => y !== 0)
        .map((imag) => ({ real: 0, imag })),
    ];
  }
  override add_coordinate_labels(
    numbers?: Iterable<Scalar>,
    skip_first?: boolean,
    font_size?: number,
    options?: NumberLabelOptions,
  ): this;
  override add_coordinate_labels(
    xs?: Iterable<number>,
    ys?: Iterable<number>,
    excluding?: Iterable<number>,
    options?: NumberLabelOptions,
  ): VGroup;
  override add_coordinate_labels(
    numbers?: Iterable<Scalar>,
    skip_first: boolean | Iterable<number> = true,
    font_size: number | Iterable<number> = 36,
    options: NumberLabelOptions = {},
  ): VGroup {
    if (typeof skip_first !== "boolean" || typeof font_size !== "number") {
      const xs =
        numbers &&
        Array.from(numbers, (n) => {
          if (typeof n !== "number")
            throw new TypeError("Expected real coordinates");
          return n;
        });
      return super.add_coordinate_labels(
        xs,
        typeof skip_first === "boolean" ? undefined : skip_first,
        typeof font_size === "number" ? undefined : font_size,
        options,
      );
    }
    const labels = new VGroup();
    const style = { ...options, font_size };
    for (const number of numbers ??
      this.get_default_coordinate_values(skip_first)) {
      const { real, imag } = parts(number);
      const vertical = Math.abs(imag) > Math.abs(real);
      // kwargs persists for subsequent real values in the Python loop.
      if (vertical) style.unit_tex = "i";
      labels.add(
        (vertical ? this.y_axis : this.x_axis).get_number_mobject(
          vertical ? imag : real,
          style,
        ),
      );
    }
    this.coordinate_labels = labels;
    return this.add(labels);
  }
}
