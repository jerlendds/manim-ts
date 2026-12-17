import { TexTextFromPresetString } from "./special-tex.js";
import { Rectangle } from "../geometry.js";
import { VCube, Prismify } from "../solids.js";
import { Difference } from "../boolean-ops.js";
import { add, DOWN, midpoint } from "../../utils/math.js";
import {
  BLACK,
  GREY,
  GREY_A,
  BLUE_C,
  SMALL_BUFF,
  MED_SMALL_BUFF,
} from "../../constants.js";
import { SVGMobject, type SVGOptions } from "./svg.js";
import { VMobject, VGroup, type VectorStyle } from "../types/vector.js";
import {
  Arc,
  Polygon,
  Line,
  Circle,
  Dot,
  Square,
  AnnularSector,
} from "../geometry.js";
import { Integer, type DecimalGlyphs } from "../numbers.js";
import { Rotating } from "../../animation/rotation.js";
import {
  AnimationGroup,
  type AnimationGroupOptions,
} from "../../animation/composition.js";
import {
  PI,
  TAU,
  RIGHT,
  LEFT,
  UP,
  ORIGIN,
  OUT,
  UL,
  UR,
  DL,
  DR,
  mul,
  sub,
  rotate_vector,
  angle_of_vector,
  type Vec3,
} from "../../utils/math.js";
import {
  GREEN,
  RED,
  WHITE,
  YELLOW,
  BLUE_A,
  BLUE_B,
  BLUE_D,
  GREY_E,
  GREY_B,
  GREEN_E,
  RED_E,
  FRAME_WIDTH,
  MED_LARGE_BUFF,
} from "../../constants.js";

export class Checkmark extends TexTextFromPresetString {
  static override readonly tex = "\\ding{51}";
  static override readonly default_color = GREEN;
}
export class Exmark extends TexTextFromPresetString {
  static override readonly tex = "\\ding{55}";
  static override readonly default_color = RED;
}
export class Lightbulb extends SVGMobject {
  static readonly file_name = "lightbulb";
  constructor(options: SVGOptions) {
    super({
      height: 1,
      color: YELLOW,
      stroke_width: 3,
      fill_opacity: 0,
      ...options,
    });
    this.insert_n_curves(25);
  }
}
export class VideoIcon extends SVGMobject {
  static readonly file_name = "video_icon";
  constructor({
    width = 1.2,
    ...options
  }: Omit<SVGOptions, "width"> & { width?: number }) {
    super({ color: BLUE_A, ...options });
    this.set_width(width);
  }
}
export class VideoSeries extends VGroup {
  constructor(
    svg_string: string,
    {
      num_videos = 11,
      gradient_colors = [BLUE_B, BLUE_D],
      width = FRAME_WIDTH - MED_LARGE_BUFF,
    }: {
      num_videos?: number;
      gradient_colors?: readonly string[];
      width?: number;
    } = {},
  ) {
    if (!Number.isSafeInteger(num_videos) || num_videos < 0)
      throw new RangeError("Invalid video count");
    super(
      ...Array.from(
        { length: num_videos },
        () => new VideoIcon({ svg_string }),
      ),
    );
    this.arrange(RIGHT)
      .set_width(width)
      .set_submobject_colors_by_gradient(...gradient_colors);
  }
}

export interface SpeedometerOptions extends VectorStyle {
  arc_angle?: number;
  num_ticks?: number;
  tick_length?: number;
  needle_width?: number;
  needle_height?: number;
  needle_color?: string;
}
export class Speedometer extends VMobject {
  readonly arc: Arc;
  readonly needle: Polygon;
  readonly arc_angle: number;
  readonly num_ticks: number;
  readonly tick_length: number;
  readonly needle_width: number;
  readonly needle_height: number;
  readonly needle_color: string;
  readonly center_offset: Vec3;
  constructor(
    glyphs: DecimalGlyphs,
    {
      arc_angle = (4 * PI) / 3,
      num_ticks = 8,
      tick_length = 0.2,
      needle_width = 0.1,
      needle_height = 0.8,
      needle_color = YELLOW,
      ...style
    }: SpeedometerOptions = {},
  ) {
    super(style);
    if (!Number.isSafeInteger(num_ticks) || num_ticks < 0)
      throw new RangeError("Invalid tick count");
    this.arc_angle = arc_angle;
    this.num_ticks = num_ticks;
    this.tick_length = tick_length;
    this.needle_width = needle_width;
    this.needle_height = needle_height;
    this.needle_color = needle_color;
    const start_angle = PI / 2 + arc_angle / 2;
    this.arc = new Arc({ start_angle, angle: -arc_angle });
    this.add(this.arc);
    for (let i = 0; i < num_ticks; i++) {
      const v = rotate_vector(
        RIGHT,
        start_angle - (arc_angle * i) / Math.max(1, num_ticks - 1),
      );
      this.add(
        new Line(mul(v, 1 - tick_length), v),
        new Integer(10 * i, glyphs)
          .set_height(tick_length)
          .shift(mul(v, 1 + tick_length)),
      );
    }
    this.needle = new Polygon([LEFT, UP, RIGHT], {
      stroke_width: 0,
      fill_opacity: 1,
      fill_color: needle_color,
    });
    this.needle
      .stretch_to_fit_width(needle_width)
      .stretch_to_fit_height(needle_height)
      .rotate_about_origin(start_angle - PI / 2);
    this.add(this.needle);
    this.center_offset = this.get_center();
  }
  override get_center(): Vec3 {
    const center = super.get_center();
    return this.center_offset ? sub(center, this.center_offset) : center;
  }
  get_needle_tip() {
    const tip = this.needle.get_anchors()[1];
    if (!tip) throw new RangeError("Missing needle tip");
    return tip;
  }
  get_needle_angle() {
    return angle_of_vector(sub(this.get_needle_tip(), this.get_center()));
  }
  rotate_needle(angle: number) {
    this.needle.rotate(angle, OUT, this.arc.get_arc_center());
    return this;
  }
  move_needle_to_velocity(velocity: number) {
    const max = 10 * (this.num_ticks - 1);
    if (!max)
      throw new RangeError("Single-tick speedometer has zero velocity range");
    return this.rotate_needle(
      PI / 2 +
        this.arc_angle / 2 -
        (this.arc_angle * velocity) / max -
        this.get_needle_angle(),
    );
  }
}

export interface ClockOptions {
  stroke_color?: string;
  stroke_width?: number;
  hour_hand_height?: number;
  minute_hand_height?: number;
  tick_length?: number;
}
export class Clock extends VGroup {
  readonly ticks: VGroup;
  readonly hour_hand: Line;
  readonly minute_hand: Line;
  constructor({
    stroke_color = WHITE,
    stroke_width = 3,
    hour_hand_height = 0.3,
    minute_hand_height = 0.6,
    tick_length = 0.1,
  }: ClockOptions = {}) {
    const style = { stroke_color, stroke_width };
    const ticks = new VGroup();
    for (let i = 0; i < 12; i++) {
      const a = (i * TAU) / 12;
      const point: Vec3 = [Math.sin(a), Math.cos(a), 0];
      ticks.add(
        new Line(
          point,
          mul(point, 1 - tick_length * (i % 3 === 0 ? 2 : 1)),
          style,
        ),
      );
    }
    const hour = new Line(ORIGIN, mul(UP, hour_hand_height), style);
    const minute = new Line(ORIGIN, mul(UP, minute_hand_height), style);
    super(new Circle(style), hour, minute, ticks);
    this.ticks = ticks;
    this.hour_hand = hour;
    this.minute_hand = minute;
  }
}
export class ClockPassesTime extends AnimationGroup {
  constructor(
    clock: Clock,
    {
      hours_passed = 12,
      rate_func: _unused,
      ...options
    }: Omit<AnimationGroupOptions, "group"> & { hours_passed?: number } = {},
  ) {
    // The reference accepts rate_func but does not forward it to AnimationGroup.
    const angle = (-hours_passed * TAU) / 12,
      pivot = { about_point: clock.get_center() };
    super(
      [
        new Rotating(clock.hour_hand, angle, OUT, pivot),
        new Rotating(clock.minute_hand, 12 * angle, OUT, pivot),
      ],
      { run_time: 5, ...options, group: clock },
    );
  }
}
export interface DieFaceOptions {
  side_length?: number;
  corner_radius?: number;
  stroke_color?: string;
  stroke_width?: number;
  fill_color?: string;
  dot_radius?: number;
  dot_color?: string;
  dot_coalesce_factor?: number;
}
export class DieFace extends VGroup {
  readonly dots: VGroup;
  readonly index: number;
  constructor(
    readonly value: number,
    {
      side_length = 1,
      corner_radius = 0.15,
      stroke_color = WHITE,
      stroke_width = 2,
      fill_color = GREY_E,
      dot_radius = 0.08,
      dot_color = WHITE,
      dot_coalesce_factor = 0.5,
    }: DieFaceOptions = {},
  ) {
    const edges = [
      [ORIGIN],
      [UL, DR],
      [UL, ORIGIN, DR],
      [UL, UR, DL, DR],
      [UL, UR, ORIGIN, DL, DR],
      [UL, UR, LEFT, RIGHT, DL, DR],
    ][value - 1];
    if (!Number.isInteger(value) || !edges)
      throw new RangeError(
        "DieFace only accepts integer inputs between 1 and 6",
      );
    const square = new Square({
      side_length,
      stroke_color,
      stroke_width,
      fill_color,
      fill_opacity: 1,
    });
    square.round_corners(corner_radius);
    const dot = new Dot(ORIGIN, { radius: dot_radius, fill_color: dot_color });
    const dots = new VGroup(
      ...edges.map((v) => dot.copy().move_to(square.get_bounding_box_point(v))),
    );
    dots.space_out_submobjects(dot_coalesce_factor);
    super(square, dots);
    this.dots = dots;
    this.index = value;
  }
}
export class Dartboard extends VGroup {
  readonly radius = 3;
  readonly n_sectors = 20;
  readonly bullseye: Circle;
  constructor() {
    super();
    const angle = TAU / this.n_sectors;
    const ring = (
      a: string,
      b: string,
      inner_radius: number,
      outer_radius: number,
    ) =>
      new VGroup(
        ...Array.from(
          { length: this.n_sectors },
          (_, n) =>
            new AnnularSector({
              inner_radius,
              outer_radius,
              start_angle: n * angle,
              angle,
              fill_color: n % 2 ? b : a,
            }),
        ),
      );
    const segments = new VGroup(
      ring(GREY_B, GREY_E, 0, 1),
      ring(GREEN_E, RED_E, 0.5, 0.55),
      ring(GREEN_E, RED_E, 0.95, 1),
    ).rotate(-angle / 2);
    const bull = (radius: number, color: string) =>
      new Circle({ radius, fill_opacity: 1, stroke_width: 0 }).set_color(color);
    this.bullseye = bull(0.035, RED_E);
    this.add(...segments.submobjects, bull(0.07, GREEN_E), this.bullseye);
    this.scale(this.radius);
  }
}

export class VectorizedEarth extends SVGMobject {
  static readonly file_name = "earth";
  constructor(options: SVGOptions) {
    super({ height: 2, ...options });
    this.insert_n_curves(20);
    this.add_to_back(
      new Circle({
        stroke_width: 3,
        stroke_color: GREEN,
        fill_opacity: 1,
        fill_color: BLUE_C,
      }).replace(this),
    );
  }
}

export interface LaptopOptions {
  width?: number;
  body_dimensions?: Vec3;
  screen_thickness?: number;
  keyboard_width_to_body_width?: number;
  keyboard_height_to_body_height?: number;
  screen_width_to_screen_plate_width?: number;
  key_color_kwargs?: VectorStyle;
  body_color?: string;
  shaded_body_color?: string;
  open_angle?: number;
}
export class Laptop extends VGroup {
  readonly screen_plate: VCube;
  readonly screen: Rectangle;
  readonly axis: Line;
  constructor({
    width = 3,
    body_dimensions = [4, 3, 0.05],
    screen_thickness = 0.01,
    keyboard_width_to_body_width = 0.9,
    keyboard_height_to_body_height = 0.5,
    screen_width_to_screen_plate_width = 0.9,
    key_color_kwargs = { stroke_width: 0, fill_color: BLACK, fill_opacity: 1 },
    body_color = GREY_B,
    shaded_body_color = GREY,
    open_angle = PI / 4,
  }: LaptopOptions = {}) {
    super();
    if (!body_dimensions[2])
      throw new RangeError("Laptop body needs nonzero depth");
    const body = new VCube({ side_length: 1 });
    body_dimensions.forEach((s, i) => body.stretch(s, i));
    body
      .set_width(width)
      .set_fill(shaded_body_color, 1)
      .sort((p) => p[2]);
    const top = body.submobjects.at(-1);
    if (!(top instanceof VMobject)) throw new RangeError("Missing laptop top");
    top.set_fill(body_color);
    const plate = body.copy();
    const keyboard = new VGroup(
      ...Array.from({ length: 4 }, (_, y) =>
        new VGroup(
          ...Array.from(
            { length: 12 - (y % 2) },
            () => new Square(key_color_kwargs),
          ),
        ).arrange(RIGHT, true, SMALL_BUFF),
      ),
    ).arrange(DOWN, true, MED_SMALL_BUFF);
    keyboard.set_shape(
      keyboard_width_to_body_width * body.get_width(),
      keyboard_height_to_body_height * body.get_height(),
    );
    keyboard
      .next_to(body, OUT, 0.1 * SMALL_BUFF)
      .shift(mul(UP, MED_SMALL_BUFF));
    body.add(keyboard);
    plate.stretch(screen_thickness / body_dimensions[2], 2);
    const screen = new Rectangle({
      stroke_width: 0,
      fill_color: BLACK,
      fill_opacity: 1,
    });
    screen
      .replace(plate, 0, true)
      .scale(screen_width_to_screen_plate_width)
      .next_to(plate, OUT, 0.1 * SMALL_BUFF);
    plate.add(screen).next_to(body, UP, 0);
    plate.rotate(open_angle, RIGHT, plate.get_bottom());
    this.screen_plate = plate;
    this.screen = screen;
    this.axis = new Line(
      body.get_corner(add(UL, OUT)),
      body.get_corner(add(UR, OUT)),
      { color: BLACK, stroke_width: 2 },
    );
    this.add(body, plate, this.axis);
  }
}

type KeyDims = readonly [number, number];
export interface PianoOptions {
  n_white_keys?: number;
  black_pattern?: readonly number[];
  white_keys_per_octave?: number;
  white_key_dims?: KeyDims;
  black_key_dims?: KeyDims;
  key_buff?: number;
  white_key_color?: string;
  black_key_color?: string;
  total_width?: number;
}
function pianoKey([width, height]: KeyDims, fill_color: string) {
  return new Rectangle({
    width,
    height,
    fill_color,
    fill_opacity: 1,
    stroke_width: 0,
  });
}
export class Piano extends VGroup {
  readonly n_white_keys: number;
  readonly black_pattern: readonly number[];
  readonly white_keys_per_octave: number;
  readonly white_key_dims: KeyDims;
  readonly black_key_dims: KeyDims;
  readonly key_buff: number;
  readonly white_key_color: string;
  readonly black_key_color: string;
  readonly total_width: number;
  white_keys: VMobject = new VGroup();
  black_keys = new VGroup();
  constructor({
    n_white_keys = 52,
    black_pattern = [0, 2, 3, 5, 6],
    white_keys_per_octave = 7,
    white_key_dims = [0.15, 1],
    black_key_dims = [0.1, 0.66],
    key_buff = 0.02,
    white_key_color = WHITE,
    black_key_color = GREY_E,
    total_width = 13,
  }: PianoOptions = {}) {
    super();
    if (
      !Number.isSafeInteger(white_keys_per_octave) ||
      white_keys_per_octave <= 0
    )
      throw new RangeError("Invalid octave size");
    this.n_white_keys = n_white_keys;
    this.black_pattern = black_pattern;
    this.white_keys_per_octave = white_keys_per_octave;
    this.white_key_dims = white_key_dims;
    this.black_key_dims = black_key_dims;
    this.key_buff = key_buff;
    this.white_key_color = white_key_color;
    this.black_key_color = black_key_color;
    this.total_width = total_width;
    this.add_white_keys();
    this.add_black_keys();
    this.sort_keys();
    for (const key of this.submobjects.slice(0, -1)) key.reverse_points();
    this.set_width(total_width);
  }
  add_white_keys() {
    const keys = pianoKey(this.white_key_dims, this.white_key_color).get_grid(
      1,
      this.n_white_keys,
      { buff: this.key_buff },
    );
    if (!(keys instanceof VMobject))
      throw new TypeError("Expected vector key grid");
    this.white_keys = keys;
    this.add(...keys.submobjects);
  }
  add_black_keys() {
    const key = pianoKey(this.black_key_dims, this.black_key_color);
    const keys = this.white_keys.submobjects;
    this.black_keys = new VGroup();
    for (let i = 0; i < keys.length - 1; i++) {
      if (!this.black_pattern.includes(i % this.white_keys_per_octave))
        continue;
      const a = keys[i],
        b = keys[i + 1];
      if (!(a instanceof VMobject && b instanceof VMobject))
        throw new TypeError("Expected vector keys");
      const black = key.copy().move_to(midpoint(a.get_top(), b.get_top()), UP);
      const cut = black
        .copy()
        .set_shape(
          black.get_width() + this.key_buff,
          black.get_height() + this.key_buff,
        )
        .move_to(black, UP);
      for (const white of [a, b])
        white.become(new Difference(white, cut).match_style(white));
      this.black_keys.add(black);
    }
    this.add(...this.black_keys.submobjects);
  }
  sort_keys() {
    this.sort((p) => p[0]);
  }
}

export interface Piano3DOptions {
  shading?: Vec3;
  stroke_width?: number;
  stroke_color?: string;
  key_depth?: number;
  black_key_shift?: number;
  piano_2d_config?: PianoOptions;
}
export class Piano3D extends VGroup {
  constructor({
    shading = [1, 0.2, 0.2],
    stroke_width = 0.25,
    stroke_color = BLACK,
    key_depth = 0.1,
    black_key_shift = 0.05,
    piano_2d_config = { white_key_color: GREY_A, key_buff: 0.001 },
  }: Piano3DOptions = {}) {
    const piano = new Piano(piano_2d_config);
    const blacks = new Set(piano.black_keys.submobjects);
    const keys = piano.submobjects.map((key) => {
      if (!(key instanceof VMobject))
        throw new TypeError("Expected a vector key");
      return new Prismify(key, key_depth);
    });
    super(...keys);
    this.set_stroke(stroke_color, stroke_width)
      .set_shading(...shading)
      .apply_depth_test();
    piano.submobjects.forEach((key, i) => {
      if (blacks.has(key))
        keys[i]?.shift(mul(OUT, black_key_shift)).set_color(BLACK);
    });
  }
}
