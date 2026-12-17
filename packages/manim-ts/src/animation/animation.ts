import { Mobject, Updater, AnimationBuilder } from "../mobject/mobject.js";
import { copyGraph } from "../utils/deep-copy.js";
import { EventListener } from "../event_handler/event-listener.js";
import { smooth } from "../utils/math.js";
import type { Scene } from "../scene/scene.js";

export const clip = (x: number) => Math.max(0, Math.min(1, x));
export interface Timing {
  run_time?: number;
  lag_ratio?: number;
  time_span?: readonly [number, number];
}
export interface AnimationOptions extends Timing {
  name?: string;
  remover?: boolean;
  final_alpha_value?: number;
  suspend_mobject_updating?: boolean;
  rate_func?: (alpha: number) => number;
}
export function validateOptions(options: Timing, extra: string[] = []) {
  const valid = new Set(["run_time", "time_span", "lag_ratio", ...extra]);
  for (const key of Object.keys(options))
    if (!valid.has(key))
      throw new TypeError("Unsupported animation option: " + key);
}
function validateSpan(span: Timing["time_span"]) {
  if (span && !(span[0] >= 0 && span[0] < span[1] && Number.isFinite(span[1])))
    throw new RangeError("time_span");
}
function animationDuration(value: number) {
  if (!Number.isFinite(value) || value < 0) throw new RangeError("run_time");
  return value;
}
export class Animation {
  total_time = 0;
  run_time: number;
  name: string;
  constructor(
    public mobject: Mobject,
    readonly timing: AnimationOptions = {},
  ) {
    if (!(mobject instanceof Mobject))
      throw new TypeError("Animation requires a Mobject");
    this.name = timing.name || this.constructor.name + mobject.constructor.name;
    if (new.target === Animation) {
      validateOptions(timing, [
        "name",
        "rate_func",
        "remover",
        "suspend_mobject_updating",
        "final_alpha_value",
      ]);
      this.timing = { ...timing };
    }
    validateSpan(timing.time_span);
    this.run_time = animationDuration(timing.run_time ?? 1);
    if (!Number.isFinite(timing.lag_ratio ?? 0))
      throw new RangeError("lag_ratio");
  }
  copy(): this {
    const target: this = Object.create(Object.getPrototypeOf(this));
    return copyGraph(
      this,
      target,
      (v) =>
        v instanceof Animation ||
        v instanceof Mobject ||
        v instanceof Updater ||
        v instanceof EventListener,
      new Map(),
    );
  }
  toString() {
    return this.name;
  }
  get time_span() {
    return this.timing.time_span;
  }
  set time_span(span: Timing["time_span"]) {
    validateSpan(span);
    if (span) this.timing.time_span = span;
    else delete this.timing.time_span;
  }
  get lag_ratio() {
    return this.timing.lag_ratio ?? 0;
  }
  set lag_ratio(value: number) {
    if (!Number.isFinite(value)) throw new RangeError("lag_ratio");
    this.timing.lag_ratio = value;
  }
  get rate_func() {
    return this.timing.rate_func ?? smooth;
  }
  set rate_func(value: (alpha: number) => number) {
    this.timing.rate_func = value;
  }
  get remover() {
    return this.timing.remover ?? false;
  }
  set remover(value: boolean) {
    this.timing.remover = value;
  }
  get suspend_mobject_updating() {
    return this.timing.suspend_mobject_updating ?? false;
  }
  set suspend_mobject_updating(value: boolean) {
    this.timing.suspend_mobject_updating = value;
  }
  get final_alpha_value() {
    return this.timing.final_alpha_value ?? 1;
  }
  set final_alpha_value(value: number) {
    this.timing.final_alpha_value = value;
  }
  get_run_time() {
    return Math.max(this.run_time, this.timing.time_span?.[1] ?? 0);
  }
  set_run_time(value: number) {
    this.run_time = animationDuration(value);
    return this;
  }
  get_rate_func() {
    return this.timing.rate_func ?? smooth;
  }
  set_rate_func(fn: (alpha: number) => number) {
    this.timing.rate_func = fn;
    return this;
  }
  set_name(name: string) {
    this.name = name;
    return this;
  }
  is_remover() {
    return this.timing.remover ?? false;
  }
  update_rate_info(
    run_time?: number,
    rate_func?: (alpha: number) => number,
    lag_ratio?: number,
  ) {
    if (run_time) this.set_run_time(run_time);
    if (rate_func) this.set_rate_func(rate_func);
    if (lag_ratio) this.lag_ratio = lag_ratio;
    return this;
  }
  update(alpha: number) {
    this.interpolate(alpha);
  }
  get_sub_alpha(alpha: number, index: number, num_submobjects: number) {
    const lag = this.timing.lag_ratio ?? 0;
    return this.get_rate_func()(
      clip(alpha * (1 + (num_submobjects - 1) * lag) - index * lag),
    );
  }
  protected progress(alpha: number) {
    return this.time_spanned_alpha(alpha);
  }
  time_spanned_alpha(alpha: number) {
    const span = this.timing.time_span;
    return span
      ? clip((alpha * this.run_time - span[0]) / (span[1] - span[0]))
      : alpha;
  }
  protected start?: Mobject;
  families: readonly (readonly Mobject[])[] = [];
  private resume = false;
  get starting_mobject() {
    if (!this.start) throw new Error("begin() required");
    return this.start;
  }
  get_all_mobjects(): Mobject[] | Mobject {
    return [this.mobject, this.starting_mobject];
  }
  get_reference_mobjects() {
    return [
      ...new Set(
        this.trackedObjects()
          .filter((m) => m !== this.mobject)
          .reverse(),
      ),
    ].reverse();
  }
  protected *zip_families(objects: readonly Mobject[]) {
    const families = objects.map((m) => m.get_family());
    const size = Math.min(...families.map((f) => f.length));
    for (let i = 0; i < size; i++)
      yield families.map((f) => {
        const m = f[i];
        if (!m) throw new RangeError("Missing family member");
        return m;
      });
  }
  get_all_families_zipped() {
    return this.zip_families(this.trackedObjects());
  }
  protected create_starting_mobject() {
    return this.mobject.copy();
  }
  get_interpolation_ends(): [Mobject, Mobject] | undefined {
    return undefined;
  }
  prepare_interpolation() {
    const ends = this.get_interpolation_ends();
    if (ends) this.mobject.prepare_interpolation(...ends);
  }
  begin() {
    this.run_time = this.get_run_time();
    this.mobject.set_animating_status(true);
    try {
      this.start = this.create_starting_mobject();
      this.resume =
        this.suspend_mobject_updating && !this.mobject.updating_suspended;
      if (this.suspend_mobject_updating) this.mobject.suspend_updating();
      this.families = Array.from(this.get_all_families_zipped());
      this.prepare_interpolation();
      this.interpolate(0);
    } catch (error) {
      this.release();
      throw error;
    }
  }
  clean_up_from_scene(scene: Scene) {
    if (this.is_remover()) scene.remove(this.mobject);
  }
  private release() {
    this.mobject.turn_off_interpolation_skip();
    this.mobject.set_animating_status(false);
    if (this.resume) {
      this.resume = false;
      this.mobject.resume_updating();
    }
  }
  finish() {
    try {
      this.interpolate(this.final_alpha_value);
    } finally {
      this.release();
    }
  }
  cancel() {
    this.release();
  }
  update_reference_mobjects(dt: number, fps?: number) {
    if (this.start)
      for (const m of this.get_reference_mobjects()) m.update(dt, true, fps);
  }

  private trackedObjects() {
    const values = this.get_all_mobjects();
    return values instanceof Mobject ? [...values.submobjects] : values;
  }
  interpolate(alpha: number) {
    this.interpolate_mobject(alpha);
  }
  protected interpolate_submobject(
    _m: Mobject,
    _start: Mobject,
    _t: number,
    _index: number,
  ): void {
    throw new Error("Implement interpolate_mobject or interpolate_submobject");
  }
  interpolate_mobject(alpha: number) {
    if (!this.start) throw new Error("begin() required");
    const value = this.progress(alpha);
    this.families.forEach(([m, from], i) => {
      if (!m || !from) throw new RangeError("Missing endpoint");
      this.interpolate_submobject(
        m,
        from,
        this.get_sub_alpha(value, i, this.families.length),
        i,
      );
    });
  }
}
export abstract class MobjectAnimation<
  T extends AnimationOptions = AnimationOptions,
> extends Animation {
  constructor(
    mobject: Mobject,
    readonly options: T,
    extra: string[] = [],
  ) {
    options = { ...options };
    super(mobject, options);
    validateOptions(options, [
      "name",
      "remover",
      "final_alpha_value",
      "suspend_mobject_updating",
      "rate_func",
      ...extra,
    ]);
  }
  override get_all_mobjects(): Mobject[] {
    return [this.mobject, this.starting_mobject];
  }
}
export abstract class FamilyAnimation<
  T extends AnimationOptions = AnimationOptions,
> extends MobjectAnimation<T> {
  protected abstract override interpolate_submobject(
    m: Mobject,
    start: Mobject,
    t: number,
    index: number,
  ): void;
}
export type AnimationType = Animation | AnimationBuilder;
export const DEFAULT_ANIMATION_RUN_TIME = 1;
export const DEFAULT_ANIMATION_LAG_RATIO = 0;
export function prepare_animation(a: AnimationType) {
  if (a instanceof AnimationBuilder) return a.build();
  if (a instanceof Animation) return a;
  throw new TypeError("Expected Animation or AnimationBuilder");
}
