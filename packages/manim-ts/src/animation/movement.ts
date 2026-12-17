import { type Vec3, linear, add, mul, smooth } from "../utils/math.js";
import {
  FamilyAnimation,
  type AnimationOptions,
  MobjectAnimation,
} from "./animation.js";
import type { Mobject, ComplexValue } from "../mobject/mobject.js";
import { VMobject } from "../mobject/types/vector.js";

export type HomotopyFunction = (
  x: number,
  y: number,
  z: number,
  t: number,
) => Vec3;
export class Homotopy extends FamilyAnimation {
  constructor(
    public homotopy: HomotopyFunction,
    mobject: Mobject,
    options: AnimationOptions = {},
  ) {
    super(mobject, { run_time: 3, ...options });
  }
  function_at_time_t(t: number): (p: Vec3) => Vec3 {
    return (p) => this.homotopy(...p, t);
  }
  protected interpolate_submobject(m: Mobject, start: Mobject, alpha: number) {
    m.match_points(start);
    this.deform(m, this.function_at_time_t(alpha));
  }
  protected deform(m: Mobject, fn: (p: Vec3) => Vec3) {
    m.apply_function(fn);
  }
}

export class SmoothedVectorizedHomotopy extends Homotopy {
  protected override deform(m: Mobject, fn: (p: Vec3) => Vec3) {
    if (!(m instanceof VMobject))
      throw new TypeError("Expected a VMobject for smoothing");
    m.apply_function(fn, true);
  }
}

export class ComplexHomotopy extends Homotopy {
  constructor(
    complex_homotopy: (value: ComplexValue, t: number) => ComplexValue | number,
    mobject: Mobject,
    options: AnimationOptions = {},
  ) {
    super(
      (real, imag, z, t) => {
        const w = complex_homotopy({ real, imag }, t);
        return typeof w === "number" ? [w, 0, z] : [w.real, w.imag, z];
      },
      mobject,
      options,
    );
  }
}

export interface PhaseFlowOptions extends AnimationOptions {
  virtual_time?: number;
}
export class PhaseFlow extends MobjectAnimation {
  readonly virtual_time: number;
  last_alpha?: number;
  readonly function: (p: Vec3) => Vec3;
  constructor(
    fn: (p: Vec3) => Vec3,
    mobject: Mobject,
    { virtual_time, run_time = 3, ...options }: PhaseFlowOptions = {},
  ) {
    super(mobject, {
      rate_func: linear,
      suspend_mobject_updating: false,
      ...options,
      run_time,
    });
    this.function = fn;
    this.virtual_time = virtual_time || run_time;
  }
  // This is incremental Euler integration, not evaluation from the starting copy.
  // The pin consumes raw alpha, bypassing both easing and time_span.
  override interpolate_mobject(alpha: number) {
    if (this.last_alpha !== undefined) {
      const dt = this.virtual_time * (alpha - this.last_alpha);
      this.mobject.apply_function((p) => add(p, mul(this.function(p), dt)));
    }
    this.last_alpha = alpha;
  }
}

export class MoveAlongPath extends MobjectAnimation {
  constructor(
    mobject: Mobject,
    public path: VMobject,
    options: AnimationOptions = {},
  ) {
    super(mobject, { suspend_mobject_updating: false, ...options });
  }
  override interpolate_mobject(alpha: number) {
    const progress = (this.options.rate_func ?? smooth)(alpha);
    this.mobject.move_to(this.path.quick_point_from_proportion(progress));
  }
}
