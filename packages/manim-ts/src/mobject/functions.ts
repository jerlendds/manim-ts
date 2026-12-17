// Adapted from manimlib/mobject/functions.py (3Blue1Brown, MIT).
import type { Vec3 } from "../utils/math.js";
import { VMobject, type VectorStyle } from "./types/vector.js";

export type SamplingRange = readonly [number, number, number];
type ParametricFunction = (t: number) => Vec3;
type ScalarFunction = (x: number) => number;
export interface ParametricCurveOptions extends VectorStyle {
  t_range?: SamplingRange;
  epsilon?: number;
  discontinuities?: readonly number[];
  use_smoothing?: boolean;
}

const sampleLimit = 250_000;

function checkedPoint(p: Vec3): Vec3 {
  if (p.length !== 3 || ![p[0], p[1], p[2]].every(Number.isFinite))
    throw new RangeError("Curve callback must return three finite coordinates");
  return [...p];
}

/** Editable quadratic path. Sampling includes each interval's right endpoint
 * even if the step does not divide the interval. At most 250k samples per call. */
export class ParametricCurve extends VMobject {
  protected static override readonly initialization = "manual" as const;
  t_range: SamplingRange;
  epsilon: number;
  discontinuities: readonly number[];
  use_smoothing: boolean;
  underlying_function?: ScalarFunction | ParametricFunction;
  function?: ScalarFunction;
  x_range?: readonly [number, number] | SamplingRange;

  constructor(
    public t_func: ParametricFunction,
    {
      t_range = [0, 1, 0.1],
      epsilon = 1e-8,
      discontinuities = [],
      use_smoothing = true,
      ...style
    }: ParametricCurveOptions = {},
  ) {
    super(style);
    this.t_range = Object.freeze([...t_range] as const);
    this.epsilon = epsilon;
    this.discontinuities = Object.freeze([...discontinuities]);
    this.use_smoothing = use_smoothing;
    this.initialize_mobject();
  }
  get_point_from_function(t: number): Vec3 {
    return checkedPoint(this.t_func(t));
  }
  override init_points() {
    const [low, high, step] = this.t_range;
    if (
      this.t_range.length !== 3 ||
      ![low, high, step, this.epsilon].every(Number.isFinite) ||
      step === 0
    )
      throw new RangeError("Invalid curve range, step or epsilon");
    if (this.discontinuities.length >= sampleLimit)
      throw new RangeError("Curve discontinuity limit exceeded");
    const bounds = [low, high];
    for (const t of this.discontinuities) {
      if (!Number.isFinite(t)) throw new RangeError("Nonfinite discontinuity");
      if (t > low && t < high) bounds.push(t - this.epsilon, t + this.epsilon);
    }
    bounds.sort((a, b) => a - b);
    let remaining = sampleLimit;
    for (let i = 0; i < bounds.length; i += 2) {
      const start = bounds[i],
        stop = bounds[i + 1];
      if (
        start === undefined ||
        stop === undefined ||
        !Number.isFinite(start) ||
        !Number.isFinite(stop)
      )
        throw new RangeError("Invalid interval");
      // np.arange derives its count from the nominal step, but fills with
      // (start + step) - start. Repeated addition drifts at discontinuities.
      const quotient = (stop - start) / step;
      // np.arange includes start even when the positive quotient underflows.
      const count =
        quotient === 0 && stop > start && step > 0
          ? 1
          : Math.max(0, Math.ceil(quotient));
      if (!Number.isSafeInteger(count) || count + 1 > remaining)
        throw new RangeError("Curve sample limit exceeded");
      remaining -= count + 1;
      const stride = start + step - start;
      const values: Vec3[] = [];
      const sample = (t: number) => {
        // init_points calls t_func directly, independent of accessor overrides.
        const point = checkedPoint(this.t_func(t));
        if (!point.every((x) => Number.isFinite(Math.fround(x))))
          throw new RangeError("Curve exceeds float32 point range");
        return point;
      };
      for (let j = 0; j < count; j++)
        values.push(
          sample(j === 0 ? start : j === 1 ? start + step : start + j * stride),
        );
      const endpoint = sample(stop);
      this.start_new_path(values[0] ?? endpoint);
      if (values.length) {
        values.push(endpoint);
        this.add_points_as_corners(values.slice(1));
      }
    }
    if (this.use_smoothing) this.make_smooth(true);
    return this;
  }
  get_t_func() {
    return this.t_func;
  }
  get_function() {
    return this.underlying_function ?? this.function;
  }
  get_x_range() {
    return this.x_range;
  }
}

export interface FunctionGraphOptions extends Omit<
  ParametricCurveOptions,
  "t_range"
> {
  x_range?: SamplingRange;
  /** Consumed but not forwarded by the pinned Python constructor. Use stroke_color instead. */
  color?: string;
}
export class FunctionGraph extends ParametricCurve {
  declare function: ScalarFunction;
  declare x_range: SamplingRange;
  constructor(
    fn: ScalarFunction,
    {
      x_range = [-8, 8, 0.25],
      color: _color,
      ...options
    }: FunctionGraphOptions = {},
  ) {
    if ("t_range" in options)
      throw new TypeError("Use x_range for FunctionGraph");
    super((t) => [t, fn(t), 0], { ...options, t_range: x_range });
    this.function = fn;
    this.x_range = this.t_range;
  }
}

import { FRAME_X_RADIUS, FRAME_Y_RADIUS } from "../constants.js";
import { plot_isoline } from "../utils/isoline.js";
export interface ImplicitFunctionOptions extends VectorStyle {
  x_range?: readonly [number, number];
  y_range?: readonly [number, number];
  min_depth?: number;
  max_quads?: number;
  use_smoothing?: boolean;
}
export class ImplicitFunction extends VMobject {
  constructor(
    func: (x: number, y: number) => number,
    {
      x_range = [-FRAME_X_RADIUS, FRAME_X_RADIUS],
      y_range = [-FRAME_Y_RADIUS, FRAME_Y_RADIUS],
      min_depth = 5,
      max_quads = 1500,
      use_smoothing = false,
      ...style
    }: ImplicitFunctionOptions = {},
  ) {
    super(style);
    for (const curve of plot_isoline(
      func,
      x_range,
      y_range,
      min_depth,
      max_quads,
    )) {
      const [start, ...rest] = curve;
      if (start) this.start_new_path(start).add_points_as_corners(rest);
    }
    if (use_smoothing) this.make_smooth();
  }
}
