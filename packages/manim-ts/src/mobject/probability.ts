// manimlib/mobject/probability.py
import { type Vec3, LEFT, RIGHT, UP, DOWN, mul } from "../utils/math.js";
import {
  BLUE,
  BLUE_E,
  GREEN_E,
  GREY_B,
  GREY_D,
  MAROON_B,
  YELLOW,
  MED_LARGE_BUFF,
  MED_SMALL_BUFF,
  SMALL_BUFF,
} from "../constants.js";
import { VMobject, VGroup, type VectorStyle } from "./types/vector.js";
import { Line, Rectangle } from "./geometry.js";
import { Brace } from "./svg/brace.js";
import type { TexFactory } from "./svg/tex.js";
import { color_gradient } from "../utils/color.js";

class Parts extends VGroup {
  braces?: VGroup;
  labels?: VGroup;
  label_kwargs?: { labels: VGroup; direction: Vec3; buff: number };
}
type Labels = Iterable<string | VMobject>;
export interface SampleOptions extends VectorStyle {
  width?: number;
  height?: number;
  default_label_scale_val?: number;
  tex?: TexFactory;
  tex_text?: TexFactory;
}
function requireTex(factory?: TexFactory) {
  if (!factory)
    throw new Error("Prepare a TeX factory for this label or brace");
  return factory;
}
export class SampleSpace extends Rectangle {
  default_label_scale_val: number;
  private readonly tex?: TexFactory;
  private readonly tex_text?: TexFactory;
  horizontal_parts?: Parts;
  vertical_parts?: Parts;
  title?: VMobject;
  declare label?: string;
  constructor({
    tex,
    tex_text,
    default_label_scale_val = 1,
    ...style
  }: SampleOptions = {}) {
    super({
      width: 3,
      height: 3,
      fill_color: GREY_D,
      fill_opacity: 1,
      stroke_width: 0.5,
      stroke_color: GREY_B,
      ...style,
    });
    this.tex = tex;
    this.tex_text = tex_text;
    this.default_label_scale_val = default_label_scale_val;
  }
  add_title(title = "Sample space", buff = MED_SMALL_BUFF) {
    this.title = requireTex(this.tex_text)(title)
      .set_max_width(this.get_width())
      .next_to(this, UP, buff);
    this.add(this.title);
  }
  add_label(label: string) {
    this.label = label;
  }
  complete_p_list(input: readonly number[] | number) {
    const values = typeof input === "number" ? [input] : [...input];
    const remainder = 1 - values.reduce((s, p) => s + p, 0);
    if (Math.abs(remainder) > 0.0001) values.push(remainder);
    return values;
  }
  get_division_along_dimension(
    input: readonly number[] | number,
    dim: number,
    colors: readonly string[],
    vect: Vec3,
  ) {
    const list = this.complete_p_list(input),
      palette = color_gradient(colors, list.length);
    const edge = mul(vect, -1),
      parts = new Parts();
    let point = this.get_edge_center(edge);
    list.forEach((p, i) => {
      const part = new SampleSpace({ tex: this.tex, tex_text: this.tex_text });
      part
        .set_fill(palette[i], 1)
        .replace(this, 0, true)
        .stretch(p, dim)
        .move_to(point, edge);
      point = part.get_edge_center(vect);
      parts.add(part);
    });
    return parts;
  }
  get_horizontal_division(
    input: readonly number[] | number,
    colors: readonly string[] = [GREEN_E, BLUE_E],
    vect: Vec3 = DOWN,
  ) {
    return this.get_division_along_dimension(input, 1, colors, vect);
  }
  get_vertical_division(
    input: readonly number[] | number,
    colors: readonly string[] = [MAROON_B, YELLOW],
    vect: Vec3 = RIGHT,
  ) {
    return this.get_division_along_dimension(input, 0, colors, vect);
  }
  divide_horizontally(
    ...args: Parameters<SampleSpace["get_horizontal_division"]>
  ) {
    this.horizontal_parts = this.get_horizontal_division(...args);
    this.add(this.horizontal_parts);
  }
  divide_vertically(...args: Parameters<SampleSpace["get_vertical_division"]>) {
    this.vertical_parts = this.get_vertical_division(...args);
    this.add(this.vertical_parts);
  }
  get_subdivision_braces_and_labels(
    parts: Parts | undefined,
    labels: Labels,
    direction: Vec3,
    buff = SMALL_BUFF,
  ) {
    if (!parts) throw new Error("Divide the sample space first");
    const braces = new VGroup(),
      mobs = new VGroup();
    const tex = requireTex(this.tex);
    let i = 0;
    for (const label of labels) {
      const part = parts.submobjects[i++];
      if (!part) break;
      const brace = new Brace(part, { tex, direction, buff });
      const mob =
        typeof label === "string"
          ? tex(label).scale(this.default_label_scale_val)
          : label;
      mobs.add(mob.next_to(brace, direction, buff));
      braces.add(brace);
    }
    parts.braces = braces;
    parts.labels = mobs;
    parts.label_kwargs = { labels: mobs.copy(), direction, buff };
    return new VGroup(braces, mobs);
  }
  get_side_braces_and_labels(
    labels: Labels,
    direction: Vec3 = LEFT,
    buff?: number,
  ) {
    return this.get_subdivision_braces_and_labels(
      this.horizontal_parts,
      labels,
      direction,
      buff,
    );
  }
  get_top_braces_and_labels(labels: Labels, buff?: number) {
    return this.get_subdivision_braces_and_labels(
      this.vertical_parts,
      labels,
      UP,
      buff,
    );
  }
  get_bottom_braces_and_labels(labels: Labels, buff?: number) {
    return this.get_subdivision_braces_and_labels(
      this.vertical_parts,
      labels,
      DOWN,
      buff,
    );
  }
  add_braces_and_labels() {
    for (const parts of [this.horizontal_parts, this.vertical_parts]) {
      if (parts?.braces) this.add(parts.braces);
      if (parts?.labels) this.add(parts.labels);
    }
  }
  at(index: number) {
    const item = (
      this.horizontal_parts ??
      this.vertical_parts ??
      this
    ).submobjects.at(index);
    if (!item) throw new RangeError("No such subdivision");
    return item;
  }
}
export interface BarChartOptions {
  height?: number;
  width?: number;
  n_ticks?: number;
  include_x_ticks?: boolean;
  tick_width?: number;
  tick_height?: number;
  label_y_axis?: boolean;
  y_axis_label_height?: number;
  max_value?: number | null;
  bar_colors?: readonly string[];
  bar_fill_opacity?: number;
  bar_stroke_width?: number;
  bar_names?: readonly string[];
  bar_label_scale_val?: number;
  tex?: TexFactory;
}
export function barAxisLabel(value: number) {
  const x = value * 100,
    lo = Math.floor(x);
  const n = (x - lo === 0.5 ? lo + Math.abs(lo % 2) : Math.round(x)) / 100;
  return Number.isInteger(n) ? n.toFixed(1) : String(n);
}
export class BarChart extends VGroup {
  readonly height: number;
  readonly width: number;
  readonly n_ticks: number;
  readonly n_ticks_x: number;
  readonly include_x_ticks: boolean;
  readonly tick_width: number;
  readonly tick_height: number;
  readonly label_y_axis: boolean;
  readonly y_axis_label_height: number;
  readonly max_value: number;
  readonly bar_colors: readonly string[];
  readonly bar_fill_opacity: number;
  readonly bar_stroke_width: number;
  readonly bar_names: readonly string[];
  readonly bar_label_scale_val: number;
  private readonly tex?: TexFactory;
  x_axis: Line;
  y_axis: Line;
  y_axis_labels?: VGroup;
  bars: VGroup;
  bar_labels: VGroup;
  constructor(
    input: Iterable<number>,
    {
      height = 4,
      width = 6,
      n_ticks = 4,
      include_x_ticks = false,
      tick_width = 0.2,
      tick_height = 0.15,
      label_y_axis = true,
      y_axis_label_height = 0.25,
      max_value = 1,
      bar_colors = [BLUE, YELLOW],
      bar_fill_opacity = 0.8,
      bar_stroke_width = 3,
      bar_names = [],
      bar_label_scale_val = 0.75,
      tex,
      ...rest
    }: BarChartOptions = {},
  ) {
    super();
    if (Object.keys(rest).length)
      throw new TypeError("Unsupported chart option");
    const values = [...input];
    if (
      !values.length ||
      !Number.isSafeInteger(n_ticks) ||
      n_ticks < 0 ||
      n_ticks > 100000
    )
      throw new RangeError("Invalid bar or tick count");
    this.width = width;
    this.height = height;
    this.n_ticks = n_ticks;
    this.n_ticks_x = values.length;
    this.tick_width = tick_width;
    this.tick_height = tick_height;
    this.include_x_ticks = include_x_ticks;
    this.label_y_axis = label_y_axis;
    this.y_axis_label_height = y_axis_label_height;
    this.max_value = max_value ?? values.reduce((a, b) => Math.max(a, b));
    if (!this.max_value || !Number.isFinite(this.max_value))
      throw new RangeError("Invalid maximum");
    this.bar_colors = bar_colors;
    this.bar_fill_opacity = bar_fill_opacity;
    this.bar_stroke_width = bar_stroke_width;
    this.bar_names = bar_names;
    this.bar_label_scale_val = bar_label_scale_val;
    this.tex = tex;
    [this.x_axis, this.y_axis] = this.add_axes();
    [this.bars, this.bar_labels] = this.add_bars(values);
    this.center();
  }
  add_axes(): [Line, Line] {
    const x = new Line(mul(LEFT, this.tick_width / 2), mul(RIGHT, this.width));
    const y = new Line(mul(DOWN, MED_LARGE_BUFF), mul(UP, this.height));
    const ticks = new VGroup(),
      labels = new VGroup();
    for (let i = 0; i <= this.n_ticks; i++) {
      const t = i / Math.max(1, this.n_ticks);
      const tick = new Line(LEFT, RIGHT)
        .set_width(this.tick_width)
        .move_to(mul(UP, t * this.height));
      ticks.add(tick);
      if (this.label_y_axis)
        labels.add(
          requireTex(this.tex)(barAxisLabel(t * this.max_value))
            .set_height(this.y_axis_label_height)
            .next_to(tick, LEFT, SMALL_BUFF),
        );
    }
    y.add(ticks);
    if (this.include_x_ticks) {
      const group = new VGroup();
      for (let i = 0; i <= this.n_ticks_x; i++)
        group.add(
          new Line(UP, DOWN)
            .set_height(this.tick_height)
            .move_to(mul(RIGHT, (this.width * i) / this.n_ticks_x)),
        );
      x.add(group);
    }
    this.add(x, y);
    if (this.label_y_axis) {
      this.y_axis_labels = labels;
      this.add(labels);
    }
    this.x_axis = x;
    this.y_axis = y;
    return [x, y];
  }
  add_bars(values: readonly number[]): [VGroup, VGroup] {
    const buff = this.width / (2 * values.length);
    const bars = new VGroup(),
      labels = new VGroup();
    values.forEach((value, i) => {
      const bar = new Rectangle({
        height: (value / this.max_value) * this.height,
        width: buff,
        stroke_width: this.bar_stroke_width,
        fill_opacity: this.bar_fill_opacity,
      });
      bars.add(bar.move_to(mul(RIGHT, (2 * i + 0.5) * buff), [-5, -1, 0]));
    });
    bars.set_color_by_gradient(...this.bar_colors);
    this.bar_names.slice(0, values.length).forEach((name, i) => {
      const bar = bars.submobjects[i];
      if (bar)
        labels.add(
          requireTex(this.tex)(name)
            .scale(this.bar_label_scale_val)
            .next_to(bar, DOWN, SMALL_BUFF),
        );
    });
    this.add(bars, labels);
    this.bars = bars;
    this.bar_labels = labels;
    return [bars, labels];
  }
  change_bar_values(values: Iterable<number>) {
    let index = 0;
    for (const value of values) {
      const bar = this.bars.submobjects[index++];
      if (!bar) break;
      const bottom = bar.get_bottom();
      bar
        .stretch_to_fit_height((value / this.max_value) * this.height)
        .move_to(bottom, DOWN);
    }
  }
}
