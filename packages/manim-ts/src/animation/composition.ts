import {
  type AnimationOptions,
  Animation,
  validateOptions,
  prepare_animation,
  clip,
  type AnimationType,
  type Timing,
} from "./animation.js";
import { Mobject, Group } from "../mobject/mobject.js";
import { VGroup, VMobject } from "../mobject/types/vector.js";
import { interpolate, integer_interpolate } from "../utils/math.js";
import type { Scene } from "../scene/scene.js";

export const DEFAULT_LAGGED_START_LAG_RATIO = 0.05;
export interface AnimationGroupOptions extends AnimationOptions {
  group?: Mobject;
  group_type?: (...members: Mobject[]) => Mobject;
}
export class AnimationGroup extends Animation {
  // Derived groups need to call their instance factories after super() and
  // before registering the child schedule. Never call them on a partial this.
  protected static readonly defer_group = Symbol("defer_group");
  get group() {
    return this.mobject;
  }
  private children: readonly Animation[] = [];
  get animations() {
    return this.children;
  }
  private naturalDuration = 0;
  get max_end_time() {
    return this.naturalDuration;
  }
  anims_with_timings: readonly (readonly [Animation, number, number])[] = [];
  constructor(
    inputs: Iterable<AnimationType> | typeof AnimationGroup.defer_group,
    options: AnimationGroupOptions = {},
  ) {
    validateOptions(options, [
      "name",
      "group",
      "group_type",
      "remover",
      "rate_func",
      "suspend_mobject_updating",
      "final_alpha_value",
    ]);
    if (inputs === AnimationGroup.defer_group) {
      super(options.group ?? new VGroup(), { ...options });
    } else {
      const animations = Array.from(inputs, prepare_animation);
      super(AnimationGroup.groupFor(animations, options), { ...options });
      this.installSchedule(animations, options);
    }
  }
  private static groupFor(
    animations: readonly Animation[],
    options: AnimationGroupOptions,
  ) {
    if (options.group) return options.group;
    const members = [
      ...new Set(animations.map((anim) => anim.mobject).reverse()),
    ].reverse();
    return (
      options.group_type?.(...members) ??
      (members.every((m) => m instanceof VMobject)
        ? new VGroup(...members)
        : new Group(...members))
    );
  }
  protected initialize_group(
    animations: readonly Animation[],
    options: AnimationGroupOptions,
  ) {
    this.mobject = AnimationGroup.groupFor(animations, options);
    if (!options.name)
      this.name = this.constructor.name + this.mobject.constructor.name;
    this.installSchedule(animations, options);
  }
  private installSchedule(
    animations: readonly Animation[],
    options: AnimationGroupOptions,
  ) {
    this.children = animations.slice();
    this.build_animations_with_timings(this.lag_ratio);
    let duration = 0;
    for (const [, , end] of this.anims_with_timings)
      duration = Math.max(duration, end);
    this.naturalDuration = duration;
    this.set_run_time(
      Math.max(options.run_time ?? duration, this.time_span?.[1] ?? 0),
    );
  }
  build_animations_with_timings(lag_ratio: number) {
    if (!Number.isFinite(lag_ratio)) throw new RangeError("lag_ratio");
    let time = 0;
    this.anims_with_timings = this.animations.map((anim) => {
      const start = time,
        end = start + anim.get_run_time();
      if (!Number.isFinite(end))
        throw new RangeError("Non-finite animation schedule");
      time = interpolate(start, end, lag_ratio);
      return [anim, start, end] as const;
    });
  }
  get_all_mobjects() {
    return this.group;
  }
  cancel() {
    this.group.set_animating_status(false);
    for (const anim of this.animations) anim.cancel();
  }
  begin() {
    this.group.set_animating_status(true);
    let begun = 0;
    try {
      for (const anim of this.animations) {
        anim.begin();
        begun++;
      }
    } catch (error) {
      this.group.set_animating_status(false);
      while (begun) this.animations[--begun]?.cancel();
      throw error;
    }
  }
  interpolate(alpha: number) {
    const t = this.progress(alpha) * this.max_end_time;
    for (const [anim, start, end] of this.anims_with_timings)
      anim.interpolate(end === start ? 0 : clip((t - start) / (end - start)));
  }
  update_reference_mobjects(dt: number, fps?: number) {
    for (const anim of this.animations) anim.update_reference_mobjects(dt, fps);
  }
  finish() {
    this.group.set_animating_status(false);
    for (const anim of this.animations) anim.finish();
  }
  clean_up_from_scene(scene: Scene) {
    for (const anim of this.animations) anim.clean_up_from_scene(scene);
  }
}
export class Succession extends AnimationGroup {
  active_animation?: Animation;
  constructor(
    inputs: readonly AnimationType[],
    options: AnimationGroupOptions = {},
  ) {
    super(inputs, { lag_ratio: 1, ...options });
  }
  override begin() {
    this.active_animation = this.animations[0];
    if (!this.active_animation) throw new RangeError("Empty succession");
    this.active_animation.begin();
  }
  override update_reference_mobjects(dt: number, fps?: number) {
    this.active_animation?.update_reference_mobjects(dt, fps);
  }
  override interpolate(alpha: number) {
    const [index, t] = integer_interpolate(
      0,
      this.animations.length,
      this.progress(alpha),
    );
    const next = this.animations[index];
    if (!next || !this.active_animation) throw new Error("No active child");
    if (next !== this.active_animation) {
      this.active_animation.finish();
      this.active_animation = next;
      next.begin();
    }
    next.interpolate(t);
  }
  override finish() {
    this.active_animation?.finish();
  }
  override cancel() {
    this.active_animation?.cancel();
  }
}
export class LaggedStart extends AnimationGroup {
  constructor(
    inputs: readonly AnimationType[],
    options: AnimationGroupOptions = {},
  ) {
    super(inputs, { lag_ratio: DEFAULT_LAGGED_START_LAG_RATIO, ...options });
  }
}
export class LaggedStartMap extends LaggedStart {
  constructor(
    anim_func: (m: Mobject) => AnimationType,
    group: Mobject,
    options: Timing = {},
  ) {
    super(
      group.split().map((m) => anim_func(m)),
      { run_time: 2, ...options, group },
    );
  }
}
