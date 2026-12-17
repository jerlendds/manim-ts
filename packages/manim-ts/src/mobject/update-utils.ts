// manimlib/mobject/mobject_update_utils.py (MIT)
import { DEG, RIGHT, mul, type Vec3 } from "../utils/math.js";
import { Mobject, type Updater } from "./mobject.js";
import type { Animation, AnimationOptions } from "../animation/animation.js";

// Explicit receiver replaces Python's method.__self__. Rebind to copies on update.
export function assert_is_mobject_method(object: unknown, method: unknown) {
  if (!(object instanceof Mobject) || typeof method !== "function")
    throw new TypeError("Expected a Mobject receiver and callable method");
}
export function always<T extends Mobject, A extends unknown[]>(
  object: T,
  method: (m: T, ...args: A) => void,
  ...args: A
): T {
  assert_is_mobject_method(object, method);
  object.add_updater((m) => {
    if (!sameReceiver(m, object))
      throw new TypeError("Updater receiver changed type");
    method(m, ...args);
  });
  return object;
}
function sameReceiver<T extends Mobject>(m: Mobject, source: T): m is T {
  return m === source || m instanceof source.constructor;
}
export function f_always<T extends Mobject, A extends unknown[]>(
  object: T,
  method: (m: T, ...args: A) => void,
  generate: () => A,
): T {
  assert_is_mobject_method(object, method);
  object.add_updater((m) => {
    if (!sameReceiver(m, object))
      throw new TypeError("Updater receiver changed type");
    method(m, ...generate());
  });
  return object;
}
export function always_redraw<T extends Mobject, A extends unknown[]>(
  create: (...args: A) => T,
  ...args: A
): T {
  const mob = create(...args);
  mob.add_updater(() => mob.become(create(...args)));
  return mob;
}
export function always_shift<T extends Mobject>(
  object: T,
  direction: Vec3 = RIGHT,
  rate = 0.1,
): T {
  return object.add_updater((m, dt) => m.shift(mul(direction, dt * rate)));
}
export function always_rotate<T extends Mobject>(
  object: T,
  rate = 20 * DEG,
  axis?: Vec3,
  about_point?: Vec3,
): T {
  return object.add_updater((m, dt) => m.rotate(dt * rate, axis, about_point));
}

type RateOptions = Pick<
  AnimationOptions,
  "run_time" | "rate_func" | "lag_ratio"
>;
export function turn_animation_into_updater(
  animation: Animation,
  cycle = false,
  { run_time, rate_func, lag_ratio }: RateOptions = {},
) {
  animation.update_rate_info(run_time, rate_func, lag_ratio);
  animation.timing.suspend_mobject_updating = false;
  animation.begin();
  animation.total_time = 0;
  const update: Updater = (m, dt) => {
    // Sample before stepping; the updater is first called with dt=0 on attachment.
    const ratio = animation.total_time / animation.get_run_time();
    const alpha = cycle
      ? ratio - Math.floor(ratio)
      : Math.max(0, Math.min(1, ratio));
    if (!cycle && alpha >= 1) {
      animation.finish();
      m.remove_updater(update);
      return;
    }
    animation.interpolate(alpha);
    animation.update_reference_mobjects(dt);
    animation.total_time += dt;
  };
  return animation.mobject.add_updater(update);
}
export function cycle_animation(animation: Animation, options?: RateOptions) {
  return turn_animation_into_updater(animation, true, options);
}
