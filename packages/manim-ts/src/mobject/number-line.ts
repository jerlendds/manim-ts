// NumberLine uses raw shaft anchors for coordinates, not the visible tip.
import { Line, ArrowTip, type ArrowTipOptions } from "./geometry.js";
import { DecimalNumber, type DecimalGlyphs, type DecimalOptions } from "./numbers.js";
import { VGroup, type VectorStyle } from "./types/vector.js";
import { DEFAULT_LIGHT_COLOR, MED_SMALL_BUFF } from "../constants.js";
import {
  add,
  sub,
  mul,
  LEFT,
  DOWN,
  UP,
  RIGHT,
  interpolate,
  dot,
  type Vec3,
} from "../utils/math.js";
import type { SamplingRange } from "./functions.js";

export type RangeSpecifier = readonly [number, number] | SamplingRange;
export function full_range_specifier(range: RangeSpecifier): SamplingRange {
  const [a, b, step = 1] = range;
  if (
    (range.length !== 2 && range.length !== 3) ||
    ![a, b, step].every(Number.isFinite) ||
    !(a < b) ||
    step <= 0
  )
    throw new RangeError("Expected increasing finite range and positive step");
  return [a, b, step];
}
export function rangeValues(a: number, stop: number, step: number) {
  const count = Math.ceil((stop - a) / step),
    stride = a + step - a;
  if (
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > 16384 ||
    !(stride > 0)
  )
    throw new RangeError("Invalid or excessive tick range");
  return Array.from({ length: count }, (_, i) => a + stride * i);
}

export interface NumberLineOptions extends VectorStyle {
  unit_size?: number;
  width?: number;
  include_ticks?: boolean;
  tick_size?: number;
  longer_tick_multiple?: number;
  tick_offset?: number;
  big_tick_spacing?: number;
  big_tick_numbers?: readonly number[];
  include_numbers?: boolean;
  line_to_number_direction?: Vec3;
  line_to_number_buff?: number;
  include_tip?: boolean;
  tip_config?: ArrowTipOptions;
  decimal_number_config?: DecimalOptions;
  numbers_to_exclude?: readonly number[];
  glyphs?: DecimalGlyphs;
}
export interface NumberLabelOptions extends DecimalOptions {
  direction?: Vec3;
  buff?: number;
  unit_value?: number;
  unit_tex?: string;
}
function singlePoint(p: Vec3 | readonly Vec3[]): p is Vec3 {
  return typeof p[0] === "number";
}

export class NumberLine extends Line {
  readonly x_min: number;
  readonly x_max: number;
  readonly x_step: number;
  readonly x_range: RangeSpecifier;
  readonly tick_size: number;
  readonly longer_tick_multiple: number;
  readonly tick_offset: number;
  readonly big_tick_numbers: readonly number[];
  readonly include_tip: boolean;
  readonly line_to_number_direction: Vec3;
  readonly line_to_number_buff: number;
  readonly decimal_number_config: DecimalOptions;
  readonly numbers_to_exclude: readonly number[];
  readonly glyphs?: DecimalGlyphs;
  ticks?: VGroup;
  numbers?: VGroup;
  constructor(
    x_range: RangeSpecifier = [-8, 8, 1],
    {
      unit_size = 1,
      width,
      include_ticks = true,
      tick_size = 0.1,
      longer_tick_multiple = 1.5,
      tick_offset = 0,
      big_tick_spacing,
      big_tick_numbers = [],
      include_numbers = false,
      line_to_number_direction = DOWN,
      line_to_number_buff = MED_SMALL_BUFF,
      include_tip = false,
      tip_config = { width: 0.25, length: 0.25 },
      decimal_number_config = { num_decimal_places: 0, font_size: 36 },
      numbers_to_exclude = [],
      glyphs,
      color = DEFAULT_LIGHT_COLOR,
      stroke_width = 2,
      ...style
    }: NumberLineOptions = {},
  ) {
    const [a, b, step] = full_range_specifier(x_range);
    super(mul(RIGHT, a), mul(RIGHT, b), { color, stroke_width, ...style });
    this.x_range = x_range;
    this.x_min = a;
    this.x_max = b;
    this.x_step = step;
    this.tick_size = tick_size;
    this.longer_tick_multiple = longer_tick_multiple;
    this.tick_offset = tick_offset;
    this.big_tick_numbers =
      big_tick_spacing === undefined
        ? big_tick_numbers
        : rangeValues(a, b + big_tick_spacing, big_tick_spacing);
    this.include_tip = include_tip;
    this.line_to_number_direction = line_to_number_direction;
    this.line_to_number_buff = line_to_number_buff;
    this.decimal_number_config = decimal_number_config;
    this.numbers_to_exclude = numbers_to_exclude;
    this.glyphs = glyphs;
    const factor = width ? width / this.get_width() : unit_size;
    if (!Number.isFinite(factor) || factor <= 0 || this.get_width() === 0)
      throw new RangeError("Invalid axis scale");
    this.scale(factor).center();
    if (include_tip) {
      const tip = new ArrowTip(tip_config);
      tip.rotate(this.get_angle() - tip.get_angle());
      tip.shift(sub(this.get_end(), tip.get_tip_point()));
      this.put_start_and_end_on(this.get_start(), tip.get_base());
      tip
        .set_color(this.get_stroke_color())
        .set_stroke(this.get_stroke_color(), this.get_stroke_width());
      this.add(tip);
      this.tip = tip;
    }
    if (include_ticks) this.add_ticks();
    if (include_numbers) this.add_numbers();
  }
  override copy(deep = false): this {
    if (deep) return this.deepcopy();
    const clone = super.copy();
    const child = (m: VGroup | ArrowTip) =>
      clone.submobjects[this.submobjects.indexOf(m)];
    const tip = this.tip && child(this.tip),
      ticks = this.ticks && child(this.ticks),
      numbers = this.numbers && child(this.numbers);
    clone.tip = tip instanceof ArrowTip ? tip : undefined;
    clone.ticks = ticks instanceof VGroup ? ticks : undefined;
    clone.numbers = numbers instanceof VGroup ? numbers : undefined;
    return clone;
  }
  get_tick_range() {
    return rangeValues(
      this.x_min,
      this.include_tip ? this.x_max : this.x_max + this.x_step,
      this.x_step,
    ).filter((x) => x <= this.x_max);
  }
  get_tick(x: number, size = this.tick_size) {
    return new Line(mul(DOWN, size), mul(UP, size), {
      stroke_color: this.get_stroke_color(),
      stroke_width: this.get_stroke_width(),
      stroke_opacity: this.get_stroke_opacity(),
      fill_color: this.get_fill_color(),
      fill_opacity: this.get_fill_opacity(),
      fill_border_width: this.fill_border_width,
    })
      .rotate(this.get_angle())
      .move_to(this.n2p(x));
  }
  add_ticks() {
    const ticks = new VGroup();
    for (const x of this.get_tick_range()) {
      const big = this.big_tick_numbers.some(
        (n) => Math.abs(n - x) <= 1e-8 + 1e-5 * Math.abs(x),
      );
      ticks.add(
        this.get_tick(
          x,
          this.tick_size * (big ? this.longer_tick_multiple : 1),
        ),
      );
    }
    this.add(ticks);
    this.ticks = ticks;
  }
  get_tick_marks() {
    if (!this.ticks) throw new Error("No tick marks");
    return this.ticks;
  }
  number_to_point(value: number): Vec3;
  number_to_point(value: readonly number[]): Vec3[];
  number_to_point(value: number | readonly number[]): Vec3 | Vec3[] {
    const [a, b] = this.get_start_and_end();
    const one = (x: number) => {
      const alpha = (x - this.x_min) / (this.x_max - this.x_min);
      return add(mul(a, 1 - alpha), mul(b, alpha));
    };
    return typeof value === "number" ? one(value) : value.map(one);
  }
  n2p(value: number): Vec3;
  n2p(value: readonly number[]): Vec3[];
  n2p(value: number | readonly number[]) {
    return typeof value === "number"
      ? this.number_to_point(value)
      : this.number_to_point(value);
  }
  point_to_number(p: Vec3): number;
  point_to_number(p: readonly Vec3[]): number[];
  point_to_number(p: Vec3 | readonly Vec3[]) {
    const [a, b] = this.get_start_and_end(),
      d = sub(b, a);
    const one = (q: Vec3) =>
      interpolate(this.x_min, this.x_max, dot(sub(q, a), d) / dot(d, d));
    return singlePoint(p) ? one(p) : p.map(one);
  }
  p2n(p: Vec3): number;
  p2n(p: readonly Vec3[]): number[];
  p2n(p: Vec3 | readonly Vec3[]) {
    return singlePoint(p) ? this.point_to_number(p) : this.point_to_number(p);
  }
  get_unit_size() {
    return this.get_length() / (this.x_max - this.x_min);
  }
  get_number_mobject(
    x: number,
    {
      direction = this.line_to_number_direction,
      buff = this.line_to_number_buff,
      unit_value = 1,
      unit_tex = "",
      ...style
    }: NumberLabelOptions = {},
  ) {
    if (!this.glyphs) throw new Error("Number labels require prepared glyphs");
    const config = { ...this.decimal_number_config, ...style };
    if (unit_tex) config.unit = unit_tex;
    const label = new DecimalNumber(x / unit_value, this.glyphs, config);
    label.next_to(this.n2p(x), direction, buff);
    const [first, second, third] = label.submobjects;
    if (!first) throw new RangeError("Missing number label");
    if (x < 0 && direction[0] === 0)
      label.shift(mul(LEFT, first.get_width() / 2));
    if (Math.abs(x) === unit_value && unit_tex) {
      // Python's center is a view into the cached bounding box. Recomputing
      // it after removal updates that view, so move_to(center) is a no-op.
      if (x > 0) label.remove(first);
      else {
        if (!second || !third) throw new RangeError("Expected signed unit");
        label.remove(second);
        first.next_to(third, LEFT, first.get_width() / 4);
      }
    }
    return label;
  }
  add_numbers(
    x_values: Iterable<number> = this.get_tick_range(),
    excluding: Iterable<number> = this.numbers_to_exclude,
    options: NumberLabelOptions = {},
  ) {
    const excluded = new Set(excluding),
      numbers = new VGroup();
    for (const x of x_values)
      if (!excluded.has(x))
        numbers.add(this.get_number_mobject(x, { font_size: 24, ...options }));
    numbers.draw_fills_together_if_disjoint();
    this.numbers = numbers;
    this.add(numbers);
    return numbers;
  }
}
export class UnitInterval extends NumberLine {
  constructor(
    range: RangeSpecifier = [0, 1, 0.1],
    options: NumberLineOptions = {},
  ) {
    super(range, {
      unit_size: 10,
      big_tick_numbers: [0, 1],
      decimal_number_config: { num_decimal_places: 1 },
      ...options,
    });
  }
}

import { YELLOW, SMALL_BUFF } from "../constants.js";
import { rotate_vector, angle_of_vector } from "../utils/math.js";
import { Tex, type TexOutlineProvider } from "./svg/tex.js";
import type { ValueTracker } from "./value-tracker.js";
export interface SliderOptions {
  x_range?: RangeSpecifier;
  var_name?: string;
  width?: number;
  unit_size?: number;
  arrow_width?: number;
  arrow_length?: number;
  arrow_color?: string;
  font_size?: number;
  label_buff?: number;
  num_decimal_places?: number;
  tick_size?: number;
  number_line_config?: NumberLineOptions;
  arrow_tip_config?: ArrowTipOptions;
  decimal_config?: DecimalOptions;
  angle?: number;
  label_direction?: Vec3;
  add_tick_labels?: boolean;
  tick_label_font_size?: number;
}
export class Slider extends VGroup {
  readonly number_line: NumberLine;
  readonly label: Tex;
  readonly tip: ArrowTip;
  constructor(
    tracker: ValueTracker,
    glyphs: DecimalGlyphs,
    label: Tex,
    {
      x_range = [-5, 5],
      var_name,
      width = 3,
      arrow_width = 0.15,
      arrow_length = 0.15,
      arrow_color = YELLOW,
      label_buff = SMALL_BUFF,
      num_decimal_places = 2,
      tick_size = 0.05,
      number_line_config,
      arrow_tip_config,
      decimal_config,
      angle = 0,
      label_direction,
      add_tick_labels = true,
      tick_label_font_size = 16,
    }: SliderOptions = {},
  ) {
    const [x, y, z] = rotate_vector(UP, angle);
    const dir: Vec3 = label_direction ?? [
      Math.round(x * 100) / 100,
      Math.round(y * 100) / 100,
      Math.round(z * 100) / 100,
    ];
    const line = new NumberLine(x_range, {
      width,
      tick_size,
      glyphs,
      ...number_line_config,
    }).rotate(angle);
    if (add_tick_labels)
      line.add_numbers(undefined, undefined, {
        font_size: tick_label_font_size,
        buff: 2 * tick_size,
        direction: mul(dir, -1),
      });
    const tip = new ArrowTip({
      width: arrow_width,
      length: arrow_length,
      fill_color: arrow_color,
      angle: angle_of_vector(dir) - Math.PI,
      ...arrow_tip_config,
    });
    tip.add_updater((m) =>
      m.move_to(line.n2p(tracker.get_value()), mul(dir, -1)),
    );
    if (var_name !== undefined)
      label.select_parts(var_name).set_fill(arrow_color);
    const decimal = label.make_number_changeable(
      (0).toFixed(num_decimal_places),
      glyphs,
      0,
      false,
      decimal_config,
    );
    if (!(decimal instanceof DecimalNumber))
      throw new Error("Missing decimal in prepared slider label");
    decimal.add_updater((m) => {
      if (m instanceof DecimalNumber) m.set_value(tracker.get_value());
    });
    label.add_updater((m) => m.next_to(tip, dir, label_buff));
    super(line, tip, label);
    this.number_line = line;
    this.tip = tip;
    this.label = label;
    this.set_stroke(undefined, undefined, undefined, true);
  }
  static async create(
    tracker: ValueTracker,
    glyphs: DecimalGlyphs,
    provider: TexOutlineProvider,
    options: SliderOptions = {},
    signal?: AbortSignal,
  ) {
    const { var_name, font_size = 24, num_decimal_places = 2 } = options;
    const text =
      (var_name === undefined ? "" : var_name + " = ") +
      (0).toFixed(num_decimal_places);
    const label = await Tex.create(text, provider, { font_size }, signal);
    return new this(tracker, glyphs, label, options);
  }
}
