// Port of manimlib/mobject/shape_matchers.py (MIT).
import { Mobject } from "./mobject.js";
import {
  VMobject,
  VGroup,
  type VectorPaint,
  type VectorStyle,
} from "./types/vector.js";
import { Rectangle, Line, type LineOptions } from "./geometry.js";
import { LEFT, RIGHT, UL, DR, UR, DL, DOWN } from "../utils/math.js";
import {
  BLACK,
  YELLOW,
  RED,
  SMALL_BUFF,
  DEFAULT_MOBJECT_COLOR,
} from "../constants.js";
import { defaults } from "../defaults.js";

export interface SurroundOptions extends VectorStyle {
  buff?: number;
}
export class SurroundingRectangle extends Rectangle {
  buff: number;
  mobject: Mobject;
  constructor(
    mobject: Mobject,
    { buff = SMALL_BUFF, color = YELLOW, ...style }: SurroundOptions = {},
  ) {
    super({ color, ...style });
    this.buff = buff;
    this.mobject = mobject;
    this.surround(mobject);
    if (mobject.is_fixed_in_frame()) this.fix_in_frame();
  }
  override surround(m: Mobject, buff = this.buff) {
    this.mobject = m;
    this.buff = buff;
    return super.surround(m, buff);
  }
  set_buff(buff: number) {
    return this.surround(this.mobject, buff);
  }
}
export class BackgroundRectangle extends SurroundingRectangle {
  readonly original_fill_opacity: number;
  constructor(
    m: Mobject,
    {
      color = defaults().camera.background_color,
      stroke_width = 0,
      stroke_opacity = 0,
      fill_opacity = 0.75,
      buff = 0,
      ...style
    }: SurroundOptions = {},
  ) {
    super(m, {
      ...style,
      color,
      stroke_width,
      stroke_opacity,
      fill_opacity,
      buff,
    });
    this.original_fill_opacity = fill_opacity;
  }
  override set_style(style: VectorPaint, _recurse = true) {
    // shape_matchers.py deliberately locks paint except fill opacity.
    return super.set_style({
      stroke_color: BLACK,
      stroke_width: 0,
      fill_color: BLACK,
      fill_opacity: style.fill_opacity,
    });
  }
  override pointwise_become_partial(_source: VMobject, _a: number, b: number) {
    return this.set_fill(undefined, b * this.original_fill_opacity);
  }
}
export class Cross extends VGroup {
  constructor(
    m: Mobject,
    {
      stroke_color = RED,
      stroke_width = [0, 6, 0],
    }: Pick<VectorStyle, "stroke_color" | "stroke_width"> = {},
  ) {
    super(new Line(UL, DR), new Line(UR, DL));
    this.insert_n_curves(20)
      .replace(m, 0, true)
      .set_stroke(stroke_color, stroke_width);
  }
}
export class Underline extends Line {
  constructor(
    m: Mobject,
    {
      buff = SMALL_BUFF,
      stroke_color = DEFAULT_MOBJECT_COLOR,
      stroke_width = [0, 3, 3, 0],
      stretch_factor = 1.2,
      ...style
    }: LineOptions & { stretch_factor?: number } = {},
  ) {
    super(LEFT, RIGHT, style);
    if (typeof stroke_width !== "number")
      this.insert_n_curves(stroke_width.length - 2);
    this.set_stroke(stroke_color, stroke_width)
      .set_width(m.get_width() * stretch_factor)
      .next_to(m, DOWN, buff);
  }
}

// The Python methods import BackgroundRectangle locally. Bind here, after
// Rectangle has initialized, to avoid a static Mobject -> VMobject cycle.
export type BackgroundOptions = Omit<SurroundOptions, "color" | "fill_opacity">;
declare module "./mobject.js" {
  interface Mobject {
    background_rectangle?: BackgroundRectangle;
    add_background_rectangle(
      color?: string | null,
      opacity?: number,
      options?: BackgroundOptions,
    ): this;
    add_background_rectangle_to_submobjects(
      color?: string | null,
      opacity?: number,
      options?: BackgroundOptions,
    ): this;
    add_background_rectangle_to_family_members_with_points(
      color?: string | null,
      opacity?: number,
      options?: BackgroundOptions,
    ): this;
  }
}
Mobject.prototype.add_background_rectangle = function (
  color = null,
  opacity = 1,
  options = {},
) {
  const rectangle = new BackgroundRectangle(this, {
    ...options,
    color: color ?? undefined,
    fill_opacity: opacity,
  });
  this.add_to_back(rectangle);
  this.background_rectangle = rectangle;
  return this;
};
Mobject.prototype.add_background_rectangle_to_submobjects = function (...args) {
  for (const child of this.submobjects) child.add_background_rectangle(...args);
  return this;
};
Mobject.prototype.add_background_rectangle_to_family_members_with_points =
  function (...args) {
    for (const member of this.family_members_with_points())
      member.add_background_rectangle(...args);
    return this;
  };
