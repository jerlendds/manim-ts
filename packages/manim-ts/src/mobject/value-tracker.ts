import { type ComplexValue, Mobject, at } from "./mobject.js";
import { interpolate } from "../utils/math.js";

// manimlib/mobject/value_tracker.py. Track values separately from float32
// geometry. Assignment broadcasts into existing storage; become replaces it.
export type RealValues = number | readonly number[] | Float64Array;
export type ComplexValues =
  number | ComplexValue | readonly (number | ComplexValue)[] | Float64Array;
type RealResult<T> = T extends number ? number : number | Float64Array;
type ComplexResult<T> = T extends number | ComplexValue
  ? ComplexValue
  : ComplexValue | readonly ComplexValue[];
function broadcastIndex(length: number, count: number, i: number) {
  if (length === 1) return 0;
  if (length !== count)
    throw new RangeError(
      "Tracker shapes cannot broadcast: " + length + " to " + count,
    );
  return i;
}
function blendValues(
  to: Float64Array,
  a: Float64Array,
  b: Float64Array,
  t: number,
) {
  broadcastIndex(a.length, to.length, 0);
  broadcastIndex(b.length, to.length, 0);
  for (let i = 0; i < to.length; i++) {
    const x = a[a.length === 1 ? 0 : i],
      y = b[b.length === 1 ? 0 : i];
    if (x === undefined || y === undefined)
      throw new RangeError("Missing tracker component");
    to[i] = interpolate(x, y, t);
  }
}
// Subclasses can expose a different input/output type while sharing the
// numeric channel used for copying, broadcasting and interpolation.
export class ValueTracker<
  T extends RealValues = number,
  Read extends ComplexValues | string | boolean = RealResult<T>,
  Write extends ComplexValues | string | boolean = RealValues,
> extends Mobject {
  protected static override readonly initialization: "tracker" | "manual" =
    "tracker";
  protected value: Float64Array;
  constructor(value?: T) {
    super();
    this.value = new Float64Array(
      value === undefined ? [0] : typeof value === "number" ? [value] : value,
    );
    if (new.target.initialization === "tracker") this.initialize_mobject();
  }
  protected decode(values: Float64Array) {
    return values;
  }
  protected encode(value: number) {
    return value;
  }
  get_value(): Read;
  get_value(): ComplexValues | string | boolean {
    const result = this.decode(this.value);
    return result.length === 1 ? at(result, 0) : result;
  }
  set_value(value: Write): this;
  set_value(value: ComplexValues | string | boolean) {
    if (
      typeof value !== "number" &&
      !Array.isArray(value) &&
      !(value instanceof Float64Array)
    )
      throw new TypeError("Expected real tracker values");
    if (Array.isArray(value) && value.some((x) => typeof x !== "number"))
      throw new TypeError("Expected real tracker values");
    return this.writeReal(value);
  }
  private writeReal(value: RealValues) {
    if (typeof value === "number") this.value.fill(this.encode(value));
    else {
      const n = this.value.length;
      broadcastIndex(value.length, n, 0);
      const source = Float64Array.from(value);
      for (let i = 0; i < n; i++)
        this.value[i] = this.encode(at(source, value.length === 1 ? 0 : i));
    }
    return this;
  }
  increment_value(delta: number) {
    if (typeof delta !== "number")
      throw new TypeError("Real tracker requires a numeric increment");
    this.writeReal(this.decode(this.value).map((x) => x + delta));
  }
  override copy(deep = false): this {
    if (deep) return this.deepcopy();
    const m = super.copy();
    m.value = this.value.slice();
    return m;
  }
  protected override copy_data(other: Mobject) {
    if (!(other instanceof ValueTracker))
      throw new TypeError("Expected ValueTracker");
    super.copy_data(other);
    this.value = other.value.slice();
  }
  override interpolate(
    a: Mobject,
    b: Mobject,
    t: number,
    path_func?: import("../utils/math.js").PathFunction,
  ) {
    if (!(a instanceof ValueTracker && b instanceof ValueTracker))
      throw new TypeError("Expected ValueTracker endpoints");
    super.interpolate(a, b, t, path_func);
    blendValues(this.value, a.value, b.value, t);
    return this;
  }
}
export class ExponentialValueTracker<
  T extends RealValues = number,
> extends ValueTracker<T> {
  protected override decode(values: Float64Array) {
    return values.map(Math.exp);
  }
  protected override encode(value: number) {
    return Math.log(value);
  }
}
function asPair(input: number | ComplexValue): ComplexValue {
  if (typeof input === "number") return { real: input, imag: 0 };
  if (typeof input?.real !== "number" || typeof input.imag !== "number")
    throw new TypeError("Expected real and imaginary components");
  return input;
}
function complexComponents(input: ComplexValues) {
  if (typeof input === "number" || "real" in input) return [asPair(input)];
  const values: ComplexValue[] = [];
  for (const component of input) values.push(asPair(component));
  return values;
}
export class ComplexValueTracker<
  T extends ComplexValues = ComplexValue,
> extends ValueTracker<Float64Array, ComplexResult<T>, ComplexValues> {
  protected static override readonly initialization = "manual" as const;
  private imaginary: Float64Array;
  constructor(value?: T) {
    const values = complexComponents(value ?? 0);
    super(Float64Array.from(values, (v) => v.real));
    this.imaginary = Float64Array.from(values, (v) => v.imag);
    this.initialize_mobject();
  }
  override get_value(): ComplexResult<T>;
  override get_value(): ComplexValue | readonly ComplexValue[] {
    const result = Array.from(this.value, (real, i) => ({
      real,
      imag: at(this.imaginary, i),
    }));
    return result.length === 1 ? at(result, 0) : result;
  }
  override set_value(value: ComplexValues) {
    const values = complexComponents(value),
      n = this.value.length;
    broadcastIndex(values.length, n, 0);
    for (let i = 0; i < n; i++) {
      const { real, imag } = at(values, values.length === 1 ? 0 : i);
      this.value[i] = real;
      this.imaginary[i] = imag;
    }
    return this;
  }
  override increment_value(delta: number | ComplexValue) {
    const { real, imag } = asPair(delta);
    for (let i = 0; i < this.value.length; i++) {
      this.value[i] = at(this.value, i) + real;
      this.imaginary[i] = at(this.imaginary, i) + imag;
    }
  }
  override copy(deep = false): this {
    if (deep) return this.deepcopy();
    const copy = super.copy();
    copy.imaginary = this.imaginary.slice();
    return copy;
  }
  protected override copy_data(other: Mobject) {
    if (!(other instanceof ComplexValueTracker))
      throw new TypeError("Expected ComplexValueTracker");
    super.copy_data(other);
    this.imaginary = other.imaginary.slice();
  }
  override interpolate(
    a: Mobject,
    b: Mobject,
    t: number,
    path_func?: import("../utils/math.js").PathFunction,
  ) {
    if (!(a instanceof ComplexValueTracker && b instanceof ComplexValueTracker))
      throw new TypeError("Expected complex tracker endpoints");
    super.interpolate(a, b, t, path_func);
    blendValues(this.imaginary, a.imaginary, b.imaginary, t);
    return this;
  }
}
