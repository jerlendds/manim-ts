import { FamilyAnimation, type AnimationOptions } from "./animation.js";
import type { Mobject } from "../mobject/mobject.js";
import {
  TAU,
  PI,
  OUT,
  ORIGIN,
  linear,
  smooth,
  type Vec3,
} from "../utils/math.js";
interface RotationOptions extends AnimationOptions {
  about_point?: Vec3;
  about_edge?: Vec3;
}
export class Rotating extends FamilyAnimation<RotationOptions> {
  constructor(
    m: Mobject,
    readonly angle = TAU,
    readonly axis: Vec3 = OUT,
    options: RotationOptions = {},
  ) {
    super(m, { run_time: 5, rate_func: linear, ...options }, [
      "about_point",
      "about_edge",
    ]);
  }
  protected interpolate_submobject(m: Mobject, start: Mobject) {
    if (start.has_points()) m.set_points(start.get_points());
  }
  override interpolate_mobject(alpha: number) {
    // Reset every point before computing a family-wide pivot, never integrate angles.
    if (!this.start) throw new Error("begin() required");
    const starts = this.start.family_members_with_points();
    this.mobject.family_members_with_points().forEach((m, i) => {
      const start = starts[i];
      if (!start) throw new Error("Missing rotation source");
      this.interpolate_submobject(m, start);
    });
    const { about_point, about_edge, rate_func = linear } = this.options;
    const pivot =
      about_point ??
      (about_edge ? this.mobject.get_bounding_box_point(about_edge) : ORIGIN);
    this.mobject.rotate(
      rate_func(this.progress(alpha)) * this.angle,
      this.axis,
      pivot,
    );
  }
}
export class Rotate extends Rotating {
  constructor(
    m: Mobject,
    angle = PI,
    axis: Vec3 = OUT,
    options: RotationOptions = {},
  ) {
    super(m, angle, axis, {
      run_time: 1,
      rate_func: smooth,
      about_edge: ORIGIN,
      ...options,
    });
  }
}
