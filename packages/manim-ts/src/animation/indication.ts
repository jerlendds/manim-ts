// Attention, emphasis and passing flashes (manimlib/animation/indication.py, MIT).
import { Mobject } from "../mobject/mobject.js";
import { VMobject, VGroup } from "../mobject/types/vector.js";
import { Circle, Dot, Line } from "../mobject/geometry.js";
import { SurroundingRectangle, Underline } from "../mobject/shape-matchers.js";
import { ShowPassingFlash, ShowCreation } from "./creation.js";
import { FadeIn, FadeOut } from "./fading.js";
import {
  AnimationGroup,
  Succession,
  type AnimationGroupOptions,
} from "./composition.js";
import {
  FamilyAnimation,
  type AnimationOptions,
  type Animation,
} from "./animation.js";
import { Transform, type TransformOptions } from "./transform.js";
import {
  FRAME_X_RADIUS,
  FRAME_Y_RADIUS,
  GREY,
  YELLOW,
  SMALL_BUFF,
} from "../constants.js";
import {
  RIGHT,
  UP,
  OUT,
  ORIGIN,
  TAU,
  interpolate,
  smooth,
  mul,
  add,
  there_and_back,
  wiggle,
  squish_rate_func,
  type Vec3,
} from "../utils/math.js";
import { Homotopy } from "./movement.js";

type Target = Vec3 | Mobject;
export class FocusOn extends Transform {
  readonly color: string;
  readonly opacity: number;
  constructor(
    readonly focus_point: Target,
    {
      opacity = 0.2,
      color = GREY,
      run_time = 2,
      remover = true,
      ...options
    }: TransformOptions & { opacity?: number; color?: string } = {},
  ) {
    const carrier = new VMobject();
    super(carrier, carrier, { ...options, run_time, remover });
    this.color = color;
    this.opacity = opacity;
  }
  protected override create_target() {
    return new Dot(ORIGIN, { radius: 0 })
      .set_fill(this.color, this.opacity)
      .add_updater((dot) => dot.move_to(this.focus_point));
  }
  protected override create_starting_mobject() {
    return new Dot(ORIGIN, {
      radius: FRAME_X_RADIUS + FRAME_Y_RADIUS,
      stroke_width: 0,
      fill_color: this.color,
      fill_opacity: 0,
    });
  }
}
export class Indicate extends Transform {
  readonly scale_factor: number;
  readonly color: string;
  constructor(
    m: Mobject,
    {
      scale_factor = 1.2,
      color = YELLOW,
      rate_func = there_and_back,
      ...options
    }: TransformOptions & { scale_factor?: number; color?: string } = {},
  ) {
    super(m, m, { ...options, rate_func });
    this.scale_factor = scale_factor;
    this.color = color;
  }
  protected override create_target() {
    return this.mobject.copy().scale(this.scale_factor).set_color(this.color);
  }
}
export class CircleIndicate extends Transform {
  constructor(
    m: Mobject,
    {
      scale_factor = 1.2,
      rate_func = there_and_back,
      stroke_color = YELLOW,
      stroke_width = 3,
      remover = true,
      ...options
    }: TransformOptions & {
      scale_factor?: number;
      stroke_color?: string;
      stroke_width?: number;
    } = {},
  ) {
    if (!Number.isFinite(scale_factor) || scale_factor === 0)
      throw new RangeError("Invalid indication scale");
    const circle = new Circle({ stroke_color, stroke_width }).surround(m);
    super(
      circle
        .copy()
        .set_stroke(undefined, 0)
        .scale(1 / scale_factor),
      circle,
      { ...options, rate_func, remover },
    );
  }
}
type PassingOptions = AnimationOptions & { time_width?: number };
export class ShowCreationThenDestruction extends ShowPassingFlash {
  constructor(m: VMobject, options: PassingOptions = {}) {
    super(m, { time_width: 2, ...options });
  }
}
export class ShowCreationThenFadeOut extends Succession {
  constructor(m: VMobject, options: AnimationGroupOptions = {}) {
    super([new ShowCreation(m), new FadeOut(m)], { remover: true, ...options });
  }
}
export class Flash extends AnimationGroup {
  readonly lines: VGroup;
  color: string;
  line_length: number;
  num_lines: number;
  flash_radius: number;
  line_stroke_width: number;
  constructor(
    public point: Target,
    {
      color = YELLOW,
      line_length = 0.2,
      num_lines = 12,
      flash_radius = 0.3,
      line_stroke_width = 3,
      run_time = 1,
      ...options
    }: Omit<AnimationGroupOptions, "group"> & {
      color?: string;
      line_length?: number;
      num_lines?: number;
      flash_radius?: number;
      line_stroke_width?: number;
    } = {},
  ) {
    super(AnimationGroup.defer_group, { ...options, run_time });
    this.color = color;
    this.line_length = line_length;
    this.num_lines = num_lines;
    this.flash_radius = flash_radius;
    this.line_stroke_width = line_stroke_width;
    this.lines = this.create_lines();
    this.initialize_group(this.create_line_anims(), {
      ...options,
      group: this.lines,
      run_time,
    });
  }
  create_lines(): VGroup {
    const { color, line_length, num_lines, flash_radius, line_stroke_width } =
      this;
    if (!Number.isSafeInteger(num_lines) || num_lines < 1 || num_lines > 16384)
      throw new RangeError("Invalid flash line count");
    const lines = new VGroup();
    const step = TAU / num_lines;
    for (let i = 0; i < Math.ceil(TAU / step); i++) {
      lines.add(
        new Line(ORIGIN, mul(RIGHT, line_length))
          .shift(mul(RIGHT, flash_radius - line_length))
          .rotate(i * step, OUT, ORIGIN),
      );
    }
    return lines
      .set_stroke(color, line_stroke_width)
      .add_updater((group) => group.move_to(this.point));
  }
  create_line_anims(): Animation[] {
    return this.lines.submobjects.map((line) => {
      if (!(line instanceof VMobject))
        throw new TypeError("Flash lines must be vector objects");
      return new ShowCreationThenDestruction(line);
    });
  }
}

interface SweepOptions extends PassingOptions {
  taper_width?: number;
}
export class VShowPassingFlash extends FamilyAnimation {
  readonly time_width: number;
  readonly taper_width: number;
  private readonly profiles = new Map<VMobject, number[]>();
  constructor(
    m: VMobject,
    {
      time_width = 0.3,
      taper_width = 0.05,
      remover = true,
      ...options
    }: SweepOptions = {},
  ) {
    super(m, { ...options, remover });
    if (
      !(time_width > 0) ||
      !Number.isFinite(time_width) ||
      !Number.isFinite(taper_width)
    )
      throw new RangeError("Invalid flash width");
    this.time_width = time_width;
    this.taper_width = taper_width;
  }
  taper_kernel(x: number) {
    return x < this.taper_width ? x : x > 1 - this.taper_width ? 1 - x : 1;
  }
  override begin() {
    this.profiles.clear();
    for (const part of this.mobject.get_family()) {
      if (!(part instanceof VMobject))
        throw new TypeError("Expected vector family");
      this.profiles.set(
        part,
        part
          .get_stroke_widths()
          .map(
            (width, i, arr) =>
              width * this.taper_kernel(i / Math.max(1, arr.length - 1)),
          ),
      );
    }
    super.begin();
  }
  protected interpolate_submobject(m: Mobject, _from: Mobject, t: number) {
    if (!(m instanceof VMobject)) throw new TypeError("Expected vector family");
    const widths = this.profiles.get(m);
    if (!widths) throw new Error("Flash family changed");
    if (!widths.length) return;
    const sigma = this.time_width / 6,
      mu = interpolate(-this.time_width / 2, 1 + this.time_width / 2, t);
    m.set_stroke(
      undefined,
      widths.map((w, i) => {
        const distance = i / Math.max(1, widths.length - 1) - mu;
        return Math.abs(distance) > 3 * sigma
          ? 0
          : w * Math.exp(-0.5 * (distance / sigma) ** 2);
      }),
    );
  }
  private restoreWidths() {
    const current = this.mobject.get_family();
    this.start?.get_family().forEach((source, i) => {
      const part = current[i];
      if (source instanceof VMobject && part instanceof VMobject)
        part.set_stroke(
          undefined,
          source.has_points()
            ? source.get_stroke_widths()
            : source.get_stroke_width(),
          undefined,
          undefined,
          undefined,
          false,
        );
    });
    this.profiles.clear();
  }
  override finish() {
    try {
      super.finish();
    } finally {
      this.restoreWidths();
    }
  }
  override cancel() {
    super.cancel();
    this.restoreWidths();
  }
}
interface AroundOptions extends SweepOptions {
  stroke_width?: number;
  color?: string;
  buff?: number;
  n_inserted_curves?: number;
}
export class FlashAround extends VShowPassingFlash {
  static get_path(m: Mobject, buff: number): VMobject {
    return new SurroundingRectangle(m, { buff });
  }
  constructor(
    m: Mobject,
    {
      time_width = 1,
      taper_width = 0,
      stroke_width = 4,
      color = YELLOW,
      buff = SMALL_BUFF,
      n_inserted_curves = 100,
      ...options
    }: AroundOptions = {},
  ) {
    const path = new.target.get_path(m, buff);
    if (m.is_fixed_in_frame()) path.fix_in_frame();
    path.insert_n_curves(n_inserted_curves);
    path
      .set_points(path.get_points_without_null_curves())
      .set_stroke(color, stroke_width);
    super(path, { ...options, time_width, taper_width });
  }
}
export class FlashUnder extends FlashAround {
  static override get_path(m: Mobject, buff: number) {
    return new Underline(m, { buff, stretch_factor: 1 });
  }
}

interface RectOptions extends PassingOptions {
  stroke_width?: number;
  stroke_color?: string;
  buff?: number;
}
export abstract class AnimationOnSurroundingRectangle extends AnimationGroup {
  static create_animation(
    rect: SurroundingRectangle,
    options: PassingOptions,
  ): Animation {
    return new ShowPassingFlash(rect, options);
  }
  constructor(
    m: Mobject,
    {
      stroke_width = 2,
      stroke_color = YELLOW,
      buff = SMALL_BUFF,
      ...options
    }: RectOptions = {},
  ) {
    const rect = new SurroundingRectangle(m, {
      stroke_width,
      stroke_color,
      buff,
    });
    rect.add_updater((r) => r.move_to(m));
    super([new.target.create_animation(rect, options)]);
  }
}
export class ShowPassingFlashAround extends AnimationOnSurroundingRectangle {}
export class ShowCreationThenDestructionAround extends AnimationOnSurroundingRectangle {
  static override create_animation(
    rect: SurroundingRectangle,
    options: PassingOptions,
  ) {
    return new ShowCreationThenDestruction(rect, options);
  }
}
export class ShowCreationThenFadeAround extends AnimationOnSurroundingRectangle {
  static override create_animation(
    rect: SurroundingRectangle,
    options: PassingOptions,
  ) {
    return new ShowCreationThenFadeOut(rect, options);
  }
}
export class WiggleOutThenIn extends FamilyAnimation {
  constructor(
    m: Mobject,
    {
      scale_value = 1.1,
      rotation_angle = 0.01 * TAU,
      n_wiggles = 6,
      scale_about_point,
      rotate_about_point,
      run_time = 2,
      ...options
    }: AnimationOptions & {
      scale_value?: number;
      rotation_angle?: number;
      n_wiggles?: number;
      scale_about_point?: Vec3;
      rotate_about_point?: Vec3;
    } = {},
  ) {
    super(m, { ...options, run_time });
    this.scale_value = scale_value;
    this.rotation_angle = rotation_angle;
    this.n_wiggles = n_wiggles;
    this.scale_about_point = scale_about_point;
    this.rotate_about_point = rotate_about_point;
  }
  readonly scale_value: number;
  readonly rotation_angle: number;
  readonly n_wiggles: number;
  readonly scale_about_point?: Vec3;
  readonly rotate_about_point?: Vec3;
  get_scale_about_point() {
    return this.scale_about_point ?? this.mobject.get_center();
  }
  get_rotate_about_point() {
    return this.rotate_about_point ?? this.mobject.get_center();
  }
  protected interpolate_submobject(m: Mobject, from: Mobject, t: number) {
    m.match_points(from).scale(
      interpolate(1, this.scale_value, there_and_back(t)),
      this.get_scale_about_point(),
    );
    m.rotate(
      wiggle(t, this.n_wiggles) * this.rotation_angle,
      OUT,
      this.get_rotate_about_point(),
    );
  }
}
export class TurnInsideOut extends Transform {
  constructor(m: Mobject, options: TransformOptions = {}) {
    super(m, m, { path_arc: Math.PI / 2, ...options });
  }
  protected override create_target() {
    return this.mobject.copy().reverse_points();
  }
}
export class FlashyFadeIn extends AnimationGroup {
  constructor(
    m: VMobject,
    {
      stroke_width = 2,
      fade_lag = 0,
      time_width = 1,
      ...options
    }: AnimationGroupOptions & {
      stroke_width?: number;
      fade_lag?: number;
      time_width?: number;
    } = {},
  ) {
    const outline = m
      .copy()
      .set_fill(undefined, 0)
      .set_stroke(undefined, stroke_width, 1);
    super(
      [
        new FadeIn(m, {
          rate_func: squish_rate_func(options.rate_func ?? smooth, fade_lag, 1),
        }),
        new VShowPassingFlash(outline, { time_width }),
      ],
      options,
    );
  }
}

export class ApplyWave extends Homotopy {
  constructor(
    m: Mobject,
    {
      direction = UP,
      amplitude = 0.2,
      run_time: _run_time = 1,
      ...options
    }: AnimationOptions & { direction?: Vec3; amplitude?: number } = {},
  ) {
    const left = m.get_left()[0],
      width = m.get_right()[0] - left,
      vector = mul(direction, amplitude);
    if (!width)
      throw new RangeError("Cannot propagate a wave across zero width");
    // At the pin ApplyWave consumes run_time without forwarding it. Homotopy
    // consequently supplies its own default rather than the advertised one.
    super(
      (x: number, y: number, z: number, t: number) => {
        const power = Math.exp(2 * ((x - left) / width - 0.5));
        return add([x, y, z], mul(vector, there_and_back(t ** power)));
      },
      m,
      options,
    );
  }
}
