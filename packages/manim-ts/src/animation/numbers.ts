import { MobjectAnimation, type AnimationOptions } from "./animation.js";
import {
  DecimalNumber,
  type DecimalValue,
  combine,
} from "../mobject/numbers.js";
import { interpolate } from "../utils/math.js";

export class ChangingDecimal extends MobjectAnimation {
  constructor(
    readonly decimal_mob: DecimalNumber,
    readonly number_update_func: (alpha: number) => DecimalValue,
    options: AnimationOptions = {},
  ) {
    if (!(decimal_mob instanceof DecimalNumber))
      throw new TypeError("Expected DecimalNumber");
    super(decimal_mob, { suspend_mobject_updating: false, ...options });
  }
  override interpolate_mobject(alpha: number) {
    if (!this.start) throw new Error("begin() required");
    // The pinned whole-object hook uses time_spanned_alpha directly, not rate_func.
    this.decimal_mob.set_value(this.number_update_func(this.progress(alpha)));
  }
}
export class ChangeDecimalToValue extends ChangingDecimal {
  constructor(
    mob: DecimalNumber,
    target_number: DecimalValue,
    options: AnimationOptions = {},
  ) {
    const start = mob.number;
    super(
      mob,
      (t) => combine(start, target_number, (a, b) => interpolate(a, b, t)),
      options,
    );
  }
}
export class CountInFrom extends ChangingDecimal {
  constructor(
    mob: DecimalNumber,
    source_number: DecimalValue = 0,
    options: AnimationOptions = {},
  ) {
    const target = mob.get_value();
    super(
      mob,
      (t) =>
        combine(source_number, target, (a, b) =>
          interpolate(a, b, Math.min(1, Math.max(0, t))),
        ),
      options,
    );
  }
}
