import type { Mobject } from "../mobject/mobject.js";
import { MobjectAnimation, type AnimationOptions } from "./animation.js";
import { smooth, type Vec3, sub, add } from "../utils/math.js";

export class UpdateFromFunc<
  T extends Mobject = Mobject,
> extends MobjectAnimation {
  declare readonly mobject: T;
  constructor(
    mobject: T,
    public update_function: (m: T) => void,
    options: AnimationOptions = {},
  ) {
    super(mobject, { suspend_mobject_updating: false, ...options });
  }
  override interpolate_mobject(_alpha: number) {
    this.update_function(this.mobject);
  }
}

export class UpdateFromAlphaFunc<
  T extends Mobject = Mobject,
> extends MobjectAnimation {
  declare readonly mobject: T;
  constructor(
    mobject: T,
    public update_function: (m: T, alpha: number) => void,
    options: AnimationOptions = {},
  ) {
    super(mobject, { suspend_mobject_updating: false, ...options });
  }
  override interpolate_mobject(alpha: number) {
    this.update_function(
      this.mobject,
      (this.options.rate_func ?? smooth)(this.progress(alpha)),
    );
  }
}

export class MaintainPositionRelativeTo extends MobjectAnimation {
  readonly diff: Vec3;
  constructor(
    mobject: Mobject,
    public tracked_mobject: Mobject,
    options: AnimationOptions = {},
  ) {
    super(mobject, options);
    this.diff = sub(mobject.get_center(), tracked_mobject.get_center());
  }
  override interpolate_mobject(_alpha: number) {
    const delta = sub(
      this.tracked_mobject.get_center(),
      this.mobject.get_center(),
    );
    this.mobject.shift(add(delta, this.diff));
  }
}
