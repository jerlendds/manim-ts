// manimlib/mobject/changing.py
import {
  BLUE_D,
  BLUE_B,
  BLUE_E,
  GREY_BROWN,
  DEFAULT_MOBJECT_COLOR,
} from "../constants.js";
import { smooth, type Vec3 } from "../utils/math.js";
import { Mobject } from "./mobject.js";
import { VMobject, VGroup, type VectorStyle } from "./types/vector.js";

export interface BoundaryOptions {
  colors?: readonly string[];
  max_stroke_width?: number;
  cycle_rate?: number;
  back_and_forth?: boolean;
  draw_rate_func?: (t: number) => number;
  fade_rate_func?: (t: number) => number;
}
export class AnimatedBoundary extends VGroup {
  readonly boundary_copies: readonly [VMobject, VMobject];
  readonly palette: readonly string[];
  max_stroke_width: number;
  cycle_rate: number;
  back_and_forth: boolean;
  draw_rate_func: (t: number) => number;
  fade_rate_func: (t: number) => number;
  total_time = 0;
  constructor(
    readonly vmobject: VMobject,
    {
      colors = [BLUE_D, BLUE_B, BLUE_E, GREY_BROWN],
      max_stroke_width = 3,
      cycle_rate = 0.5,
      back_and_forth = true,
      draw_rate_func = smooth,
      fade_rate_func = smooth,
    }: BoundaryOptions = {},
  ) {
    super();
    if (!colors.length) throw new RangeError("Empty boundary palette");
    this.palette = colors;
    this.max_stroke_width = max_stroke_width;
    this.cycle_rate = cycle_rate;
    this.back_and_forth = back_and_forth;
    this.draw_rate_func = draw_rate_func;
    this.fade_rate_func = fade_rate_func;
    const copy = () =>
      vmobject.copy().set_stroke(undefined, 0).set_fill(undefined, 0);
    this.boundary_copies = [copy(), copy()];
    this.add(...this.boundary_copies);
    this.add_updater((_m, dt) => this.update_boundary_copies(dt));
  }
  update_boundary_copies(dt: number) {
    const time = this.total_time * this.cycle_rate;
    const alpha = time - Math.floor(time);
    const draw = this.draw_rate_func(alpha),
      fade = this.fade_rate_func(alpha);
    const [growing, fading] = this.boundary_copies;
    const index =
      ((Math.floor(time) % this.palette.length) + this.palette.length) %
      this.palette.length;
    const reverse = this.back_and_forth && Math.abs(Math.trunc(time) % 2) === 1;
    this.full_family_become_partial(
      growing,
      this.vmobject,
      reverse ? 1 - draw : 0,
      reverse ? 1 : draw,
    );
    growing.set_stroke(this.palette[index], this.max_stroke_width);
    if (time >= 1) {
      this.full_family_become_partial(fading, this.vmobject, 0, 1);
      fading.set_stroke(
        this.palette.at(index - 1),
        (1 - fade) * this.max_stroke_width,
      );
    }
    this.total_time += dt;
    return this;
  }
  full_family_become_partial(
    target: VMobject,
    source: VMobject,
    a: number,
    b: number,
  ) {
    const left = target.family_members_with_points(),
      right = source.family_members_with_points();
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      const l = left[i],
        r = right[i];
      if (!(l instanceof VMobject && r instanceof VMobject))
        throw new TypeError("Expected vector children");
      l.pointwise_become_partial(r, a, b);
    }
    return this;
  }
}

export interface TraceOptions extends Omit<VectorStyle, "stroke_opacity"> {
  time_traced?: number;
  time_per_anchor?: number;
  stroke_opacity?: number | readonly number[];
}
function traceCount(n: number) {
  if (!Number.isSafeInteger(n) || n < 0 || n > 1_000_000)
    throw new RangeError("Trace requires 0–1,000,000 samples");
  return n;
}
export class TracedPath extends VMobject {
  time = 0;
  time_traced: number;
  time_per_anchor: number;
  traced_points: Vec3[] = [];
  readonly stroke_config;
  constructor(
    readonly traced_point_func: () => Vec3,
    {
      time_traced = Infinity,
      time_per_anchor = 1 / 15,
      stroke_color = DEFAULT_MOBJECT_COLOR,
      stroke_width = 2,
      stroke_opacity = 1,
      ...style
    }: TraceOptions = {},
  ) {
    super(style);
    if (!(time_traced >= 0 && time_per_anchor > 0))
      throw new RangeError("Invalid trace duration");
    this.time_traced = time_traced;
    this.time_per_anchor = time_per_anchor;
    this.stroke_config = {
      color: stroke_color,
      width: stroke_width,
      opacity: stroke_opacity,
    };
    this.add_updater((m, dt) => {
      if (!(m instanceof TracedPath))
        throw new TypeError("Expected TracedPath");
      m.update_path(dt);
    });
  }
  override copy(deep = false): this {
    if (deep) return this.deepcopy();
    const result = super.copy();
    result.traced_points = this.traced_points.map((p) => [...p]);
    return result;
  }
  update_path(dt: number) {
    if (dt === 0) return this;
    if (!Number.isFinite(dt) || dt < 0)
      throw new RangeError("Invalid trace step");
    const count =
      this.time_traced === Infinity
        ? undefined
        : traceCount(Math.trunc(this.time_traced / dt + 0.5));
    const point: Vec3 = [...this.traced_point_func()];
    this.traced_points.push(point);
    let points = this.traced_points;
    if (count !== undefined) {
      const n = points.length;
      points =
        n < count
          ? points.concat(Array<Vec3>(count - n).fill(point))
          : points.slice(n - count);
      if (n > 10 * count && count > 0)
        this.traced_points = this.traced_points.slice(-count);
    }
    if (points.length) this.set_points_smoothly(points);
    const { color, width, opacity } = this.stroke_config;
    this.set_stroke(color, width, opacity);
    this.time += dt;
    return this;
  }
}
export class TracingTail extends TracedPath {
  constructor(source: Mobject | (() => Vec3), options: TraceOptions = {}) {
    super(source instanceof Mobject ? () => source.get_center() : source, {
      time_traced: 1,
      stroke_width: [0, 3],
      stroke_opacity: [0, 1],
      ...options,
    });
    const point = this.traced_point_func();
    this.traced_points = Array.from(
      {
        length: traceCount(Math.trunc(this.time_traced / this.time_per_anchor)),
      },
      () => [...point],
    );
  }
}
