import type { Mobject } from "../mobject/mobject.js";
import { VMobject } from "../mobject/types/vector.js";
import {
  FamilyAnimation,
  type AnimationOptions,
  MobjectAnimation,
} from "./animation.js";
import type { Scene } from "../scene/scene.js";
import { Surface } from "../mobject/types/surface.js";
import {
  smooth,
  double_smooth,
  integer_interpolate,
  linear,
} from "../utils/math.js";
import type { StringMobject } from "../mobject/svg/string.js";

function vector(m?: Mobject) {
  if (!(m instanceof VMobject)) throw new TypeError("Expected a vector family");
  return m;
}
export abstract class ShowPartial extends FamilyAnimation {
  constructor(m: VMobject | Surface, options: AnimationOptions = {}) {
    super(m, options);
  }
  abstract get_bounds(t: number): readonly [number, number];
  protected interpolate_submobject(m: Mobject, start: Mobject, t: number) {
    if (m instanceof Surface && start instanceof Surface)
      m.pointwise_become_partial(start, ...this.get_bounds(t));
    else
      vector(m).pointwise_become_partial(vector(start), ...this.get_bounds(t));
  }
}
export class ShowCreation extends ShowPartial {
  constructor(m: VMobject | Surface, options: AnimationOptions = {}) {
    super(m, { lag_ratio: 1, ...options });
  }
  get_bounds(t: number): [number, number] {
    return [0, t];
  }
}
export class Uncreate extends ShowCreation {
  constructor(m: VMobject | Surface, options: AnimationOptions = {}) {
    super(m, { remover: true, rate_func: (t) => smooth(1 - t), ...options });
  }
}
export class ShowPassingFlash extends ShowPartial {
  readonly time_width: number;
  constructor(
    m: VMobject,
    {
      time_width = 0.1,
      ...options
    }: AnimationOptions & { time_width?: number } = {},
  ) {
    super(m, { remover: true, ...options });
    this.time_width = time_width;
  }
  get_bounds(t: number): [number, number] {
    const upper = (1 + this.time_width) * t;
    return [Math.max(0, upper - this.time_width), Math.min(1, upper)];
  }
  override finish() {
    super.finish();
    const starts = this.start?.get_family();
    this.mobject
      .get_family()
      .forEach((m, i) =>
        vector(m).pointwise_become_partial(vector(starts?.[i]), 0, 1),
      );
  }
}
interface OutlineOptions extends AnimationOptions {
  stroke_color?: string;
  stroke_width?: number;
}
export class DrawBorderThenFill extends FamilyAnimation<OutlineOptions> {
  outline?: VMobject;
  private crossed = new Set<Mobject>();
  override get_interpolation_ends(): [Mobject, Mobject] {
    if (!this.outline) throw new Error("Missing outline");
    return [this.outline, this.starting_mobject];
  }
  constructor(m: VMobject, options: OutlineOptions = {}) {
    super(
      m,
      { run_time: 2, rate_func: double_smooth, stroke_width: 2, ...options },
      ["stroke_color", "stroke_width"],
    );
  }
  get_outline() {
    const outline = vector(this.mobject).copy().set_fill(undefined, 0);
    for (const part of outline.family_members_with_points()) {
      const v = vector(part);
      v.set_stroke(
        this.options.stroke_color ?? v.get_stroke_color(),
        this.options.stroke_width,
        undefined,
        vector(this.mobject).stroke_behind,
      );
    }
    return outline;
  }
  override begin() {
    this.mobject.set_animating_status(true);
    try {
      this.outline = this.get_outline();
      this.crossed.clear();
      super.begin();
      vector(this.mobject).match_style(this.outline);
    } catch (error) {
      this.cancel();
      throw error;
    }
  }
  override get_all_mobjects() {
    if (!this.outline) throw new Error("Missing outline");
    return [...super.get_all_mobjects(), this.outline];
  }
  protected interpolate_submobject(
    m: Mobject,
    start: Mobject,
    t: number,
    i: number,
  ) {
    const [index, alpha] = integer_interpolate(0, 2, t);
    const outline = vector(this.families[i]?.[2]);
    if (index === 0) {
      vector(m).pointwise_become_partial(outline, 0, alpha);
    } else {
      if (!this.crossed.has(m)) {
        m.set_data(outline.get_data());
        this.crossed.add(m);
      }
      m.interpolate(outline, start, alpha);
    }
  }
}
export class Write extends DrawBorderThenFill {
  constructor(m: VMobject, options: OutlineOptions = {}) {
    const size = m.family_members_with_points().length;
    const { run_time = -1, lag_ratio = -1, ...rest } = options;
    super(m, {
      rate_func: linear,
      stroke_color: m.get_color(),
      ...rest,
    });
    this.set_run_time(this.compute_run_time(size, run_time));
    this.lag_ratio = this.compute_lag_ratio(size, lag_ratio);
    this.options.run_time = this.run_time;
  }
  compute_run_time(family_size: number, run_time: number) {
    return run_time < 0 ? (family_size < 15 ? 1 : 2) : run_time;
  }
  compute_lag_ratio(family_size: number, lag_ratio: number) {
    return lag_ratio < 0 ? Math.min(4 / (family_size + 1), 0.2) : lag_ratio;
  }
}
type SubsetOptions = AnimationOptions & {
  int_func?: (value: number) => number;
};
function round_even(x: number) {
  const floor = Math.floor(x);
  return x - floor === 0.5 ? floor + Math.abs(floor % 2) : Math.round(x);
}
export class ShowIncreasingSubsets extends MobjectAnimation {
  readonly all_submobs: readonly Mobject[];
  readonly int_func: (value: number) => number;
  constructor(
    group: Mobject,
    { int_func = round_even, ...options }: SubsetOptions = {},
  ) {
    super(group, { suspend_mobject_updating: false, ...options });
    this.all_submobs = group.submobjects.slice();
    this.int_func = int_func;
  }
  override interpolate_mobject(alpha: number) {
    const count = Math.trunc(
      this.int_func(
        (this.options.rate_func ?? smooth)(alpha) * this.all_submobs.length,
      ),
    );
    if (!Number.isFinite(count)) throw new RangeError("Nonfinite subset index");
    this.update_submobject_list(count);
  }
  update_submobject_list(index: number) {
    this.mobject.set_submobjects(this.all_submobs.slice(0, index));
  }
}
export class ShowSubmobjectsOneByOne extends ShowIncreasingSubsets {
  constructor(group: Mobject, options: SubsetOptions = {}) {
    super(group, { int_func: Math.ceil, ...options });
  }
  override update_submobject_list(index: number) {
    // The pin clips to N-1 before subtracting one, so the last member is not displayed.
    const n = Math.max(0, Math.min(index, this.all_submobs.length - 1));
    this.mobject.set_submobjects(n ? this.all_submobs.slice(n - 1, n) : []);
  }
}
export class AddTextWordByWord extends ShowIncreasingSubsets {
  constructor(
    readonly string_mobject: StringMobject,
    {
      time_per_word = 0.2,
      run_time = -1,
      rate_func = linear,
      ...options
    }: SubsetOptions & { time_per_word?: number } = {},
  ) {
    const group = string_mobject.build_groups();
    super(group, {
      ...options,
      rate_func,
      run_time:
        run_time < 0 ? time_per_word * group.submobjects.length : run_time,
    });
  }
  override clean_up_from_scene(scene: Scene) {
    scene.remove(this.mobject);
    if (!this.options.remover) scene.add(this.string_mobject);
  }
}
