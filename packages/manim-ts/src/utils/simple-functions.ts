// manimlib/utils/simple_functions.py: fdiv is true_divide, not safe division.
// Only 0/0 is masked. A provided fill value makes full_like(a) the output.
type Row = readonly number[] | Float32Array | Float64Array;
type Matrix = readonly Row[];
type Operand = number | Float32Array | Float64Array | readonly Operand[];
type Result = number | Result[];

function shape(value: Operand): number[] {
  if (typeof value === "number") return [];
  if (!Array.isArray(value)) return [value.length];
  const inner = value.length ? shape(value[0]) : [];
  for (let i = 1; i < value.length; i++) {
    const other = shape(value[i]);
    if (inner.length !== other.length || inner.some((n, j) => n !== other[j]))
      throw new RangeError("Expected rectangular division operands");
  }
  return [value.length, ...inner];
}

function dimension(a: number, b: number) {
  if (a === 1) return b;
  if (b === 1 || b === a) return a;
  throw new RangeError("Incompatible division dimensions");
}

function slice(value: Operand, skip: number, i: number): Operand {
  if (typeof value === "number" || skip > 0) return value;
  const part = value[value.length === 1 ? 0 : i];
  if (part === undefined) throw new RangeError("Missing division operand");
  return part;
}

export function fdiv(
  a: number,
  b: number,
  zero_over_zero_value?: number,
): number;
export function fdiv(
  a: Row,
  b: Row | number,
  zero_over_zero_value?: Row | number,
): number[];
export function fdiv(a: number, b: Row): number[];
export function fdiv(
  a: Matrix,
  b: Matrix | Row | number,
  zero_over_zero_value?: Matrix | Row | number,
): number[][];
export function fdiv(a: number | Row, b: Matrix): number[][];
export function fdiv(
  a: Operand,
  b: Operand,
  zero_over_zero_value?: Operand,
): Result;
export function fdiv(
  a: Operand,
  b: Operand,
  zero_over_zero_value?: Operand,
): Result {
  if (
    typeof a === "number" &&
    typeof b === "number" &&
    (zero_over_zero_value == null || typeof zero_over_zero_value === "number")
  )
    return a === 0 && b === 0 && zero_over_zero_value != null
      ? zero_over_zero_value
      : a / b;

  const left = shape(a),
    right = shape(b);
  const rank = Math.max(left.length, right.length);
  const sizes = Array.from({ length: rank }, (_, i) =>
    dimension(left.at(i - rank) ?? 1, right.at(i - rank) ?? 1),
  );
  const masked = zero_over_zero_value != null;
  const fill = zero_over_zero_value ?? 0;
  const fillShape = shape(fill);
  if (masked && (rank !== left.length || sizes.some((n, i) => n !== left[i])))
    throw new RangeError("Division result does not fit the numerator shape");
  if (
    fillShape.length > rank ||
    sizes.some((n, i) => dimension(n, fillShape.at(i - rank) ?? 1) !== n)
  )
    throw new RangeError("Fill does not fit the numerator shape");

  function divide(
    axis: number,
    x: Operand,
    y: Operand,
    replacement: Operand,
  ): Result {
    if (
      typeof x === "number" &&
      typeof y === "number" &&
      typeof replacement === "number"
    )
      return masked && x === 0 && y === 0 ? replacement : x / y;
    const length = sizes[axis];
    if (length === undefined) throw new RangeError("Invalid division shape");
    const single = masked
      ? x instanceof Float32Array
      : (x instanceof Float32Array &&
          (typeof y === "number" || y instanceof Float32Array)) ||
        (typeof x === "number" && y instanceof Float32Array);
    return Array.from({ length }, (_, i) => {
      const v = divide(
        axis + 1,
        slice(x, rank - left.length - axis, i),
        slice(y, rank - right.length - axis, i),
        slice(replacement, rank - fillShape.length - axis, i),
      );
      return single && typeof v === "number" ? Math.fround(v) : v;
    });
  }
  return divide(0, a, b, fill);
}
