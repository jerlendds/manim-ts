// utils/iterables.py, family_ops.py and dict_ops.py
import { shuffleInPlace } from "./random.js";
import type { Mobject } from "../mobject/mobject.js";
import { interpolate } from "./math.js";
export function remove_list_redundancies<T>(items: Iterable<T>) {
  return [...new Set([...items].reverse())].reverse();
}
export function list_update<T>(a: Iterable<T>, b: Iterable<T>) {
  return remove_list_redundancies([...a, ...b]);
}
export function list_difference_update<T>(a: Iterable<T>, b: Iterable<T>) {
  const excluded = new Set(b);
  return [...a].filter((x) => !excluded.has(x));
}
function at<T>(items: ArrayLike<T>, i: number): T {
  const x = items[i];
  if (x === undefined) throw new RangeError("Missing record");
  return x;
}
export function* adjacent_n_tuples<T>(items: readonly T[], n: number) {
  if (!Number.isSafeInteger(n)) throw new RangeError("Invalid tuple length");
  if (n <= 0) return;
  for (let i = 0; i < items.length; i++)
    yield Array.from({ length: n }, (_, j) =>
      at(items, j >= items.length ? i : (i + j) % items.length),
    );
}
export function* adjacent_pairs<T>(items: readonly T[]) {
  for (let i = 0; i < items.length; i++)
    yield [at(items, i), at(items, (i + 1) % items.length)] as const;
}
export function batch_by_property<T, P>(
  items: Iterable<T>,
  property: (x: T) => P,
) {
  const out: [T[], P][] = [];
  for (const item of items) {
    const key = property(item),
      last = out.at(-1);
    if (last && last[1] === key) last[0].push(item);
    else out.push([[item], key]);
  }
  return out;
}
export function batch_by_comparison<T>(
  items: Iterable<T>,
  compare: (x: T, y: T) => boolean,
) {
  const out: T[][] = [];
  for (const item of items) {
    const batch = out.at(-1);
    if (batch && compare(at(batch, batch.length - 1), item)) batch.push(item);
    else out.push([item]);
  }
  return out;
}
function isIterable(obj: object): obj is Iterable<unknown> {
  return Symbol.iterator in obj && typeof obj[Symbol.iterator] === "function";
}
export function listify(value: string): string[];
export function listify<T>(value: Iterable<T>): T[];
export function listify<T>(value: T): T[];
export function listify(value: unknown): unknown[] {
  if (typeof value === "string") return [value];
  if (value != null && typeof value === "object" && isIterable(value))
    return Array.from(value);
  return [value];
}
export function shuffled<T>(items: Iterable<T>, random?: () => number) {
  const result = [...items];
  shuffleInPlace(result, random);
  return result;
}
export function make_even<A, B>(
  a: readonly A[],
  b: readonly B[],
): readonly [readonly A[], readonly B[]] {
  const length = Math.max(a.length, b.length);
  const stretch = <T>(items: readonly T[]) =>
    Array.from({ length }, (_, i) =>
      at(items, Math.floor((i * items.length) / length)),
    );
  return a.length === b.length ? [a, b] : [stretch(a), stretch(b)];
}
function count(n: number) {
  if (!Number.isSafeInteger(n) || n < 0 || n > 16777216)
    throw new RangeError("Expected 0..16777216 entries");
  return n;
}
type Packed = Float32Array | Float64Array;
type Row = readonly number[] | Packed;
function rows(a: Row, stride: number) {
  if (!Number.isSafeInteger(stride) || stride <= 0 || a.length % stride)
    throw new RangeError("Expected complete, positive-width rows");
  return a.length / stride;
}
export function arrays_match(a: Row, b: Row, strideA = 1, strideB = strideA) {
  return (
    rows(a, strideA) === rows(b, strideB) &&
    strideA === strideB &&
    a.every((x, i) => x === b[i])
  );
}
export function array_is_constant(a: Row, stride = 1) {
  return rows(a, stride) > 0 && a.every((x, i) => x === a[i % stride]);
}

/** C-order records. Stride is the product of the trailing dimensions,
 * in components (not bytes). Unchanged shapes retain the caller's view. */
function resizeRows(
  a: Packed,
  n: number,
  stride: number,
  mode: "cycle" | "order" | "linear",
) {
  const size = rows(a, stride);
  count(n);
  if (size === n && !(size === 0 && mode === "order")) return a;
  const length = n * stride;
  if (length * a.BYTES_PER_ELEMENT > 256 * 1024 * 1024)
    throw new RangeError("Record allocation exceeds budget");
  if (size === 0 && mode === "linear")
    throw new RangeError("Cannot interpolate empty data");
  const out =
    a instanceof Float32Array
      ? new Float32Array(length)
      : new Float64Array(length);
  if (!size || !n) return out;
  if (
    mode === "cycle" ||
    (mode === "linear" && (size === 1 || array_is_constant(a, stride)))
  ) {
    out.set(a.subarray(0, length));
    for (let filled = a.length; filled < length; filled *= 2)
      out.copyWithin(filled, 0, Math.min(filled, length - filled));
    return out;
  }
  // np.linspace multiplies by a precomputed step and pins the final sample.
  const step = (size - 1) / Math.max(n - 1, 1);
  for (let i = 0; i < n; i++) {
    if (mode === "order") {
      const start = Math.floor((i * size) / n) * stride;
      out.set(a.subarray(start, start + stride), i * stride);
      continue;
    }
    const t = n > 1 && i === n - 1 ? size - 1 : i * step;
    const left = Math.floor(t) * stride,
      right = Math.ceil(t) * stride;
    for (let k = 0; k < stride; k++)
      out[i * stride + k] = interpolate(
        at(a, left + k),
        at(a, right + k),
        t % 1,
      );
  }
  return out;
}
export function resize_array(
  a: Float64Array,
  n: number,
  stride?: number,
): Float64Array;
export function resize_array(
  a: Float32Array,
  n: number,
  stride?: number,
): Float32Array;
export function resize_array(a: Packed, n: number, stride = 1) {
  return resizeRows(a, n, stride, "cycle");
}
export function resize_preserving_order(
  a: Float64Array,
  n: number,
  stride?: number,
): Float64Array;
export function resize_preserving_order(
  a: Float32Array,
  n: number,
  stride?: number,
): Float32Array;
export function resize_preserving_order(a: Packed, n: number, stride = 1) {
  return resizeRows(a, n, stride, "order");
}
export function resize_with_interpolation(
  a: Float64Array,
  n: number,
  stride?: number,
): Float64Array;
export function resize_with_interpolation(
  a: Float32Array,
  n: number,
  stride?: number,
): Float32Array;
export function resize_with_interpolation(a: Packed, n: number, stride = 1) {
  return resizeRows(a, n, stride, "linear");
}
export function index_within_group(counts: Row) {
  let total = 0;
  for (const n of counts) total = count(total + count(n));
  const out = new Int32Array(total);
  let offset = 0;
  for (const n of counts) for (let j = 0; j < n; j++) out[offset++] = j;
  return out;
}
export function keep_larger(start: Row, end: Row, _alpha: number) {
  if (start.length !== end.length && start.length !== 1 && end.length !== 1)
    throw new RangeError("Incompatible lengths");
  const n = start.length === 1 ? end.length : start.length;
  return Float64Array.from({ length: count(n) }, (_, i) =>
    Math.max(
      at(start, start.length === 1 ? 0 : i),
      at(end, end.length === 1 ? 0 : i),
    ),
  );
}
export function cartesian_product(...arrays: Row[]) {
  if (!arrays.length) throw new RangeError("Expected at least one input array");
  const n = arrays.reduce((k, a) => k * a.length, 1);
  count(n * arrays.length);
  return Array.from({ length: n }, (_, i) => {
    const row = new Float64Array(arrays.length);
    for (let j = arrays.length - 1; j >= 0; j--) {
      const a = at(arrays, j);
      row[j] = at(a, i % a.length);
      i = Math.floor(i / a.length);
    }
    return row;
  });
}
export function extract_mobject_family_members(
  items: Iterable<Mobject>,
  exclude_pointless = false,
) {
  return Array.from(items).flatMap((m) =>
    exclude_pointless ? m.family_members_with_points() : m.get_family(),
  );
}
export function recursive_mobject_remove(
  items: readonly Mobject[],
  excluded: ReadonlySet<Mobject>,
): [Mobject[], boolean] {
  const kept: Mobject[] = [];
  let changed = false;
  for (const m of items) {
    if (excluded.has(m)) {
      changed = true;
      continue;
    }
    const [children, removed] = recursive_mobject_remove(
      m.submobjects,
      excluded,
    );
    if (removed) {
      changed = true;
      kept.push(...children);
    } else kept.push(m);
  }
  return [kept, changed];
}
type Dictionary = Readonly<Record<string, unknown>>;
function dictionary(value: unknown): value is Dictionary {
  return (
    typeof value === "object" &&
    value !== null &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}
export function merge_dicts_recursively(
  ...dicts: Dictionary[]
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const obj of dicts)
    for (const [key, value] of Object.entries(obj)) {
      const old = Object.hasOwn(result, key) ? result[key] : undefined;
      const next =
        dictionary(old) && dictionary(value)
          ? merge_dicts_recursively(old, value)
          : value;
      Object.defineProperty(result, key, {
        value: next,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  return result;
}

// Canonical encodings also allow users of a small integer hash to check
// content equality on collisions. No process-randomized Python hash values.
export function structural_key(value: unknown) {
  const active = new Set<object>();
  let count = 0,
    chars = 0;
  function encode(item: unknown, depth: number): string {
    if (++count > 100000 || depth > 64)
      throw new RangeError("Structural key nesting or member limit");
    if (item === null) return "null";
    switch (typeof item) {
      case "number":
        return "n" + String(item);
      case "bigint":
        return "i" + String(item);
      case "string":
        chars += item.length;
        if (chars > 4_194_304)
          throw new RangeError("Structural string budget exceeded");
        return JSON.stringify(item);
      case "boolean":
        return String(item);
      case "undefined":
        return "undefined";
      case "object":
        break;
      default:
        throw new TypeError("Unsupported structural key component");
    }
    if (active.has(item)) throw new TypeError("Cyclic structural key");
    active.add(item);
    const child = (x: unknown) => encode(x, depth + 1);
    try {
      if (Array.isArray(item)) {
        if (item.length > 100000)
          throw new RangeError("Array too long for structural key");
        return "[" + Array.from(item, child).join(",") + "]";
      }
      if (item instanceof Set)
        return "set(" + Array.from(item, child).sort().join(",") + ")";
      if (item instanceof Map)
        return (
          "{" +
          Array.from(item, ([k, v]) => child(k) + ":" + child(v))
            .sort()
            .join(",") +
          "}"
        );
      if (
        Object.getPrototypeOf(item) !== Object.prototype &&
        Object.getPrototypeOf(item) !== null
      )
        throw new TypeError("Expected plain structural data");
      return (
        "{" +
        Object.entries(item)
          .map(([k, v]) => child(k) + ":" + child(v))
          .sort()
          .join(",") +
        "}"
      );
    } finally {
      active.delete(item);
    }
  }
  return encode(value, 0);
}
export function hash_obj(value: unknown) {
  const key = structural_key(value);
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++)
    hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  return hash >>> 0;
}
