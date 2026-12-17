// Port of manimlib/constants.py and utils/{space_ops,bezier,rate_functions}.py.
// Geometry uses xyz tuples; dimension-independent operations also accept numeric rows.
// Operations allocate their outputs; shared directions are frozen at runtime.
export type Vec3 = readonly [number, number, number];
export type Quaternion = readonly [number, number, number, number]; // SciPy: scalar last
export type Matrix3 = readonly [Vec3, Vec3, Vec3]; // rows
const direction = (x: number, y: number, z: number): Vec3 =>
  Object.freeze([x, y, z]);
export const ORIGIN = direction(0, 0, 0),
  UP = direction(0, 1, 0),
  DOWN = direction(0, -1, 0),
  RIGHT = direction(1, 0, 0),
  LEFT = direction(-1, 0, 0),
  OUT = direction(0, 0, 1),
  IN = direction(0, 0, -1);
export const UL = direction(-1, 1, 0),
  UR = direction(1, 1, 0),
  DL = direction(-1, -1, 0),
  DR = direction(1, -1, 0);
export const X_AXIS = RIGHT,
  Y_AXIS = UP,
  Z_AXIS = OUT;
export const PI = Math.PI,
  TAU = 2 * PI,
  DEG = TAU / 360,
  DEGREES = DEG,
  RADIANS = 1;
export const NORMAL = "NORMAL",
  ITALIC = "ITALIC",
  OBLIQUE = "OBLIQUE",
  BOLD = "BOLD";

export const add = ([x, y, z]: Vec3, b: Vec3): Vec3 => [
  x + b[0],
  y + b[1],
  z + b[2],
];
export const sub = ([x, y, z]: Vec3, b: Vec3): Vec3 => [
  x - b[0],
  y - b[1],
  z - b[2],
];
export const mul = ([x, y, z]: Vec3, s: number): Vec3 => [x * s, y * s, z * s];
type NumericRow = Float32Array | Float64Array | readonly number[];
function element(row: NumericRow, i: number) {
  const x = row[i];
  if (x === undefined) throw new RangeError("Missing numeric element");
  return x;
}
export function dot(a: NumericRow, b: NumericRow) {
  if (a.length !== b.length)
    throw new RangeError("Dot product dimensions differ");
  // The renderer calls this in its per-vertex loops.
  if (a.length === 3)
    return (
      element(a, 0) * element(b, 0) +
      element(a, 1) * element(b, 1) +
      element(a, 2) * element(b, 2)
    );
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += element(a, i) * element(b, i);
  return sum;
}
const crossRow = ([x, y, z]: Vec3, [a, b, c]: Vec3): Vec3 => [
  y * c - z * b,
  z * a - x * c,
  x * b - y * a,
];
type Batch = readonly Vec3[];
type PlaneVector = XY | Vec3;
type WritableVector = [number, number, number] | Float64Array;
function isBatch<T extends PlaneVector>(
  v: T | readonly T[],
): v is readonly T[] {
  return typeof v[0] !== "number";
}
function broadcastSize(...lengths: number[]) {
  const size = lengths.find((n) => n !== 1) ?? 1;
  if (lengths.some((n) => n !== 1 && n !== size))
    throw new RangeError("Incompatible vector batch sizes");
  return size;
}
function batchRow<T extends PlaneVector>(batch: readonly T[], i: number) {
  const row = batch[batch.length === 1 ? 0 : i];
  if (!row) throw new RangeError("Missing vector row");
  return row;
}
function writeVector(out: WritableVector, value: Vec3) {
  if (out.length !== 3)
    throw new RangeError("Expected three output coordinates");
  [out[0], out[1], out[2]] = value;
}
export function cross(a: Vec3, b: Vec3): Vec3;
export function cross<T extends WritableVector>(a: Vec3, b: Vec3, out: T): T;
export function cross(a: Batch, b: Batch): Vec3[];
export function cross<T extends WritableVector[]>(
  a: Batch,
  b: Batch,
  out: T,
): T;
export function cross(
  a: Vec3 | Batch,
  b: Vec3 | Batch,
  out?: WritableVector | WritableVector[],
) {
  if (!isBatch(a) && !isBatch(b)) {
    const result = crossRow(a, b);
    if (!out) return result;
    if (isVectorOutputBatch(out))
      throw new RangeError("Expected vector output");
    writeVector(out, result);
    return out;
  }
  if (!isBatch(a) || !isBatch(b)) throw new RangeError("Mixed vector ranks");
  const n = broadcastSize(a.length, b.length);
  if (n !== (out?.length ?? a.length))
    throw new RangeError("Invalid cross output shape");
  // Evaluate all products before writing: out may alias either input.
  const result = Array.from({ length: n }, (_, i) =>
    crossRow(batchRow(a, i), batchRow(b, i)),
  );
  if (!out) return result;
  if (!isVectorOutputBatch(out) || out.some((row) => row.length !== 3))
    throw new RangeError("Expected three-column output");
  out.forEach((row, i) => writeVector(row, batchRow(result, i)));
  return out;
}
function isVectorOutputBatch(
  out: WritableVector | WritableVector[],
): out is WritableVector[] {
  return Array.isArray(out) && typeof out[0] !== "number";
}
export const get_norm = (v: NumericRow) => Math.sqrt(dot(v, v));

export function get_dist(a: NumericRow, b: NumericRow) {
  // NumPy subtracts before taking the norm, so a singleton can broadcast.
  const n =
    a.length === b.length ? a.length : broadcastSize(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const d =
      element(b, b.length === 1 ? 0 : i) - element(a, a.length === 1 ? 0 : i);
    sum += d * d;
  }
  return Math.sqrt(sum);
}

export function midpoint(a: Vec3, b: Vec3): Vec3;
export function midpoint(a: XY, b: XY): XY;
export function midpoint(a: NumericRow, b: NumericRow): number[];
export function midpoint(a: NumericRow, b: NumericRow): readonly number[] {
  if (a.length !== b.length) throw new RangeError("Midpoint dimensions differ");
  if (a.length === 3)
    return [
      (element(a, 0) + element(b, 0)) / 2,
      (element(a, 1) + element(b, 1)) / 2,
      (element(a, 2) + element(b, 2)) / 2,
    ];
  return Array.from(a, (x, i) => (x + element(b, i)) / 2);
}

export function normalize(v: Vec3, fall_back?: Vec3): Vec3;
export function normalize(v: XY, fall_back?: XY): XY;
export function normalize(v: NumericRow, fall_back?: NumericRow): number[];
export function normalize(
  v: NumericRow,
  fall_back?: NumericRow,
): readonly number[] {
  const n = get_norm(v);
  if (!(n > 0))
    return fall_back == null
      ? Array<number>(v.length).fill(0)
      : Array.from(fall_back);
  if (v.length === 3)
    return [element(v, 0) / n, element(v, 1) / n, element(v, 2) / n];
  return Array.from(v, (x) => x / n);
}
export function angle_between_vectors(a: NumericRow, b: NumericRow) {
  const n = get_norm(a),
    m = get_norm(b);
  return n === 0 || m === 0
    ? 0
    : Math.acos(Math.min(1, Math.max(-1, dot(a, b) / (n * m))));
}
export const angle_of_vector = ([x, y]: XY | Vec3) => Math.atan2(y, x);
export const project_along_vector = (point: Vec3, v: Vec3) =>
  sub(point, mul(v, dot(point, v)));

export function quaternion_mult(...qs: Quaternion[]): Quaternion {
  let result: Quaternion = [0, 0, 0, 1];
  for (const [a, b, c, d] of qs) {
    const [x, y, z, w]: Quaternion = result;
    result = [
      w * a + x * d + y * c - z * b,
      w * b + y * d + z * a - x * c,
      w * c + z * d + x * b - y * a,
      w * d - x * a - y * b - z * c,
    ];
  }
  return result;
}
export const quaternion_conjugate = ([x, y, z, w]: Quaternion): Quaternion => [
  -x,
  -y,
  -z,
  w,
];
export function quaternion_from_angle_axis(
  angle: number,
  axis: Vec3,
): Quaternion {
  const unit = normalize(axis);
  if (get_norm(unit) === 0) return [0, 0, 0, 1];
  return [...mul(unit, Math.sin(angle / 2)), Math.cos(angle / 2)];
}
export function transpose(m: Matrix3): Matrix3 {
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  return [
    [a, d, g],
    [b, e, h],
    [c, f, i],
  ];
}
export const matvec = ([x, y, z]: Matrix3, v: Vec3): Vec3 => [
  dot(x, v),
  dot(y, v),
  dot(z, v),
];
// Despite its name this upstream function returns the active rotation itself.
export function rotation_matrix_transpose_from_quaternion(
  q: Quaternion,
): Matrix3 {
  const n = Math.hypot(...q);
  if (n === 0) throw new RangeError("zero norm quaternion");
  const x = q[0] / n,
    y = q[1] / n,
    z = q[2] / n,
    w = q[3] / n;
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
}
export const rotation_matrix_from_quaternion = (q: Quaternion) =>
  transpose(rotation_matrix_transpose_from_quaternion(q));
// Rodrigues form avoids an extra half-angle conversion when orienting a spline plane.
export function rotation_matrix(angle: number, axis: Vec3): Matrix3 {
  if (get_norm(axis) === 0) return [RIGHT, UP, OUT];
  const [x, y, z] = normalize(axis),
    c = Math.cos(angle),
    s = Math.sin(angle),
    t = 1 - c;
  return [
    [c + t * x * x, t * x * y - s * z, t * x * z + s * y],
    [t * y * x + s * z, c + t * y * y, t * y * z - s * x],
    [t * z * x - s * y, t * z * y + s * x, c + t * z * z],
  ];
}
export const rotation_matrix_transpose = (angle: number, axis: Vec3) =>
  transpose(rotation_matrix(angle, axis));
export const rotation_about_z = (angle: number) => rotation_matrix(angle, OUT);
export const rotate_vector = (v: Vec3, angle: number, axis: Vec3 = OUT) =>
  matvec(rotation_matrix(angle, axis), v);
export function rotation_between_vectors(a: Vec3, b: Vec3): Matrix3 {
  if (get_dist(a, b) < 1e-8) return [RIGHT, UP, OUT];
  let axis = cross(a, b);
  if (get_norm(axis) < 1e-8) axis = cross(a, RIGHT);
  if (get_norm(axis) < 1e-8) axis = cross(a, UP);
  return rotation_matrix(angle_between_vectors(a, b), axis);
}
export const z_to_vector = (v: Vec3) => rotation_between_vectors(OUT, v);

export const interpolate = (a: number, b: number, t: number) =>
  (1 - t) * a + t * b;
export const inverse_interpolate = (a: number, b: number, value: number) =>
  (value - a) / (b - a);
export const match_interpolate = (
  a: number,
  b: number,
  c: number,
  d: number,
  value: number,
) => interpolate(a, b, inverse_interpolate(c, d, value));
export const mid = (a: number, b: number) => (a + b) / 2;
export function integer_interpolate(
  start: number,
  end: number,
  t: number,
): [number, number] {
  if (t >= 1) return [end - 1, 1];
  if (t <= 0) return [start, 0];
  if (Number.isNaN(t)) throw new RangeError("invalid interpolation parameter");
  const delta = (end - start) * t;
  return [
    Math.trunc(interpolate(start, end, t)) || 0,
    delta - Math.floor(delta),
  ];
}

type Control = number | Vec3;
function mix(a: Control, b: Control, t: number): Control {
  if (typeof a === "number" && typeof b === "number")
    return interpolate(a, b, t);
  if (typeof a !== "number" && typeof b !== "number")
    return add(mul(a, 1 - t), mul(b, t));
  throw new TypeError("mixed Bézier control dimensions");
}
// De Casteljau: work on a private row; retain only one triangle edge for
// subdivision. The curve callable observes changes to its controls.
function edge(points: readonly Control[], t: number, right: boolean) {
  const row = points.slice();
  const result: Control[] = [];
  while (row.length) {
    const p = right ? row.at(-1) : row[0];
    if (p === undefined) throw new RangeError("missing control");
    result.push(p);
    for (let i = 1; i < row.length; i++) {
      const a = row[i - 1],
        b = row[i];
      if (a === undefined || b === undefined)
        throw new RangeError("missing control");
      row[i - 1] = mix(a, b, t);
    }
    row.pop();
  }
  return right ? result.reverse() : result;
}
export function bezier(points: readonly number[]): (t: number) => number;
export function bezier(points: readonly Vec3[]): (t: number) => Vec3;
export function bezier(points: readonly Control[]) {
  if (!points.length) throw new RangeError("empty Bézier curve");
  return (t: number): Control => {
    const value = edge(points, t, false).at(-1);
    if (value === undefined) throw new RangeError("empty Bézier curve");
    return typeof value === "number" ? value : [...value];
  };
}
export function partial_bezier_points(
  points: readonly number[],
  a: number,
  b: number,
): number[];
export function partial_bezier_points(
  points: readonly Vec3[],
  a: number,
  b: number,
): Vec3[];
export function partial_bezier_points(
  points: readonly Control[],
  a: number,
  b: number,
): Control[] {
  if (a === 1) {
    const last = points.at(-1);
    if (last === undefined) throw new RangeError("empty Bézier curve");
    return points.map(() => last);
  }
  return edge(edge(points, a, true), (b - a) / (1 - a), false);
}
export function partial_quadratic_bezier_points(
  points: readonly [Vec3, Vec3, Vec3],
  a: number,
  b: number,
): [Vec3, Vec3, Vec3] {
  if (a === 1) return [points[2], points[2], points[2]];
  const curve = bezier(points);
  const start = a > 0 ? curve(a) : points[0];
  const end = b < 1 ? curve(b) : points[2];
  const handle = add(mul(points[1], 1 - a), mul(points[2], a));
  const t = (b - a) / (1 - a);
  return [start, add(mul(start, 1 - t), mul(handle, t)), end];
}
export function quadratic_bezier_points_for_arc(
  angle: number,
  n_components = 8,
): Vec3[] {
  if (
    !Number.isSafeInteger(n_components) ||
    n_components <= 0 ||
    n_components > 1_000_000
  )
    throw new RangeError("arc requires 1..1000000 components");
  const step = angle / n_components / 2;
  return Array.from({ length: 2 * n_components + 1 }, (_, i): Vec3 => {
    const scale = i % 2 ? 1 / Math.cos(step) : 1;
    return [Math.cos(step * i) * scale, Math.sin(step * i) * scale, 0];
  });
}

export type RateFunction = (t: number) => number;
export const linear: RateFunction = (t) => t;
export function smooth(t: number) {
  const s = 1 - t;
  return t ** 3 * (10 * s * s + 5 * s * t + t * t);
}
export const rush_into: RateFunction = (t) => 2 * smooth(t / 2);
export const rush_from: RateFunction = (t) => 2 * smooth((t + 1) / 2) - 1;
export const slow_into: RateFunction = (t) => Math.sqrt(1 - (1 - t) * (1 - t));
export const double_smooth: RateFunction = (t) =>
  t < 0.5 ? smooth(2 * t) / 2 : (1 + smooth(2 * t - 1)) / 2;
export const there_and_back: RateFunction = (t) =>
  smooth(t < 0.5 ? 2 * t : 2 * (1 - t));
export function there_and_back_with_pause(t: number, pause_ratio = 1 / 3) {
  if (pause_ratio === 1) throw new RangeError("pause fills interval");
  const a = 2 / (1 - pause_ratio);
  return t < 0.5 - pause_ratio / 2
    ? smooth(a * t)
    : t < 0.5 + pause_ratio / 2
      ? 1
      : smooth(a - a * t);
}
export const running_start = (t: number, pull_factor = -0.5) =>
  bezier([0, 0, pull_factor, pull_factor, 1, 1, 1])(t);
export const overshoot = (t: number, pull_factor = 1.5) =>
  bezier([0, 0, pull_factor, pull_factor, 1, 1])(t);
export const not_quite_there =
  (func: RateFunction = smooth, proportion = 0.7): RateFunction =>
  (t) =>
    proportion * func(t);
export const wiggle = (t: number, wiggles = 2) =>
  there_and_back(t) * Math.sin(wiggles * PI * t);
export const squish_rate_func =
  (func: RateFunction, a = 0.4, b = 0.6): RateFunction =>
  (t) =>
    a === b ? a : t < a ? func(0) : t > b ? func(1) : func((t - a) / (b - a));
export const lingering = squish_rate_func(linear, 0, 0.8);
export function exponential_decay(t: number, half_life = 0.1) {
  if (half_life === 0) throw new RangeError("zero half-life");
  return 1 - Math.exp(-t / half_life);
}

// utils/paths.py. Each operand is N rows of 3, with matching lengths.
// A tuple gives a range of angles; Float64Array gives one angle per point
// when lengths match. Unlike NumPy we never patch the caller's array.
export type PathFunction = (
  start: readonly Vec3[],
  end: readonly Vec3[],
  alpha: number,
) => Vec3[];
export const STRAIGHT_PATH_THRESHOLD = 0.01;
function zip_path(
  start: readonly Vec3[],
  end: readonly Vec3[],
  f: (p: Vec3, q: Vec3, i: number) => Vec3,
): Vec3[] {
  if (start.length !== end.length)
    throw new RangeError("path point counts differ");
  return start.map((p, i) => {
    const q = end[i];
    if (q === undefined) throw new RangeError("missing path endpoint");
    return f(p, q, i);
  });
}
export const straight_path: PathFunction = (start, end, t) =>
  zip_path(start, end, (p, q) => add(mul(p, 1 - t), mul(q, t)));
export function path_along_arc(
  angle: number | readonly [number, number] | Float64Array,
  axis: Vec3 = OUT,
): PathFunction {
  if (typeof angle === "number" && Math.abs(angle) < STRAIGHT_PATH_THRESHOLD)
    return straight_path;
  const unit = normalize(axis, OUT);
  return (start, end, t) =>
    zip_path(start, end, (p, q, i) => {
      let theta: number;
      if (typeof angle === "number") theta = angle;
      else {
        const first = angle[0],
          last = angle.at(-1);
        if (first === undefined || last === undefined)
          throw new RangeError("missing arc angles");
        theta =
          angle instanceof Float64Array && angle.length === start.length
            ? (angle[i] ?? NaN)
            : interpolate(first, last, i / Math.max(1, start.length - 1));
        if (Math.abs(theta) < STRAIGHT_PATH_THRESHOLD)
          theta = STRAIGHT_PATH_THRESHOLD;
      }
      const half = mul(sub(q, p), 0.5);
      const center = add(
        add(p, half),
        mul(cross(unit, half), 1 / Math.tan(theta / 2)),
      );
      const offset = sub(p, center);
      // Not a rigid rotation: the axial component also follows the cosine.
      return add(
        add(center, mul(offset, Math.cos(t * theta))),
        mul(cross(unit, offset), Math.sin(t * theta)),
      );
    });
}
export const clockwise_path = () => path_along_arc(-PI);
export const counterclockwise_path = () => path_along_arc(PI);

function planarDet(p: PlaneVector, q: PlaneVector) {
  return p[0] * q[1] - p[1] * q[0];
}
export function cross2d(p: PlaneVector, q: PlaneVector): number;
export function cross2d(
  p: readonly PlaneVector[],
  q: readonly PlaneVector[],
): Float64Array;
export function cross2d(
  p: PlaneVector | readonly PlaneVector[],
  q: PlaneVector | readonly PlaneVector[],
): number | Float64Array {
  if (!isBatch(p) && !isBatch(q)) return planarDet(p, q);
  if (!isBatch(p) || !isBatch(q)) throw new RangeError("Mixed vector ranks");
  const n = broadcastSize(p.length, q.length);
  return Float64Array.from({ length: n }, (_, i) =>
    planarDet(batchRow(p, i), batchRow(q, i)),
  );
}
function spatialRow(v: Vec3) {
  return v[2] !== 0;
}
/** The pin chooses one spatial branch for the entire batch, and uses
 * a nonstandard 3D ratio rather than least squares. */
export function find_intersection(
  p0: Vec3,
  v0: Vec3,
  p1: Vec3,
  v1: Vec3,
  threshold?: number,
): Vec3;
export function find_intersection(
  p0: Batch,
  v0: Batch,
  p1: Batch,
  v1: Batch,
  threshold?: number,
): Vec3[];
export function find_intersection(
  p0: Vec3 | Batch,
  v0: Vec3 | Batch,
  p1: Vec3 | Batch,
  v1: Vec3 | Batch,
  threshold = 1e-5,
) {
  if (!isBatch(p0) && !isBatch(v0) && !isBatch(p1) && !isBatch(v1))
    return intersectionRow(
      p0,
      v0,
      p1,
      v1,
      threshold,
      [p0, v0, p1, v1].some(spatialRow),
    );
  if (!isBatch(p0) || !isBatch(v0) || !isBatch(p1) || !isBatch(v1))
    throw new RangeError("Mixed intersection ranks");
  const n = broadcastSize(p0.length, v0.length, p1.length, v1.length);
  const spatial = [p0, v0, p1, v1].some((rows) => rows.some(spatialRow));
  if (spatial && v1.length !== n)
    throw new RangeError("Cannot expand spatial cross output");
  return Array.from({ length: n }, (_, i) =>
    intersectionRow(
      batchRow(p0, i),
      batchRow(v0, i),
      batchRow(p1, i),
      batchRow(v1, i),
      threshold,
      spatial,
    ),
  );
}
function intersectionRow(
  p0: Vec3,
  v0: Vec3,
  p1: Vec3,
  v1: Vec3,
  threshold: number,
  spatial: boolean,
) {
  const a = crossRow(v1, sub(p1, p0)),
    b = crossRow(v1, v0);
  const numerator = spatial ? dot(a, a) : a[2],
    denominator = spatial ? dot(a, b) : b[2];
  return add(
    p0,
    mul(
      v0,
      numerator / (Math.abs(denominator) < threshold ? Infinity : denominator),
    ),
  );
}
/** Five interleaved control records per input cubic, including both endpoints. */
export function get_quadratic_approximation_of_cubic(
  a0: Vec3 | Batch,
  h0: Vec3 | Batch,
  h1: Vec3 | Batch,
  a1: Vec3 | Batch,
): Vec3[] {
  const starts = isBatch(a0) ? a0 : [a0],
    first = isBatch(h0) ? h0 : [h0],
    second = isBatch(h1) ? h1 : [h1],
    ends = isBatch(a1) ? a1 : [a1];
  const n = broadcastSize(
    starts.length,
    first.length,
    second.length,
    ends.length,
  );
  if (n !== starts.length)
    throw new RangeError("Cannot expand cubic start rows");
  const curves = Array.from({ length: n }, (_, i) =>
    cubicSplit(
      batchRow(starts, i),
      batchRow(first, i),
      batchRow(second, i),
      batchRow(ends, i),
    ),
  );
  const leftSpatial = curves.some(({ a0, p, middle, tangent }) =>
    [a0, p, middle, tangent].some(spatialRow),
  );
  const rightSpatial = curves.some(({ a1, end, middle, tangent }) =>
    [a1, end, middle, tangent].some(spatialRow),
  );
  return curves.flatMap(({ a0, a1, p, end, middle, tangent }): Vec3[] => [
    [...a0],
    intersectionRow(a0, p, middle, tangent, 1e-5, leftSpatial),
    middle,
    intersectionRow(a1, end, middle, tangent, 1e-5, rightSpatial),
    [...a1],
  ]);
}
function cubicSplit(a0: Vec3, h0: Vec3, h1: Vec3, a1: Vec3) {
  const p = sub(h0, a0),
    q = add(sub(h1, mul(h0, 2)), a0),
    r = sub(add(sub(a1, mul(h1, 3)), mul(h0, 3)), a0);
  const a = cross2d(q, r),
    b = cross2d(p, r),
    c = cross2d(p, q);
  const discriminant = b * b - 4 * a * c;
  let t = 0.5;
  // Upstream assigns the plus root last if both lie strictly inside.
  if (discriminant > 0)
    for (const sign of [-1, 1]) {
      const root =
        a === 0 ? -c / b : (-b + sign * Math.sqrt(discriminant)) / (2 * a);
      if (root > 0 && root < 1) t = root;
    }
  const end = sub(a1, h1);
  const middle = bezier([a0, h0, h1, a1])(t),
    tangent = bezier([p, sub(h1, h0), end])(t);
  return { a0, a1, p, end, middle, tangent };
}

// ManimGL simple_functions.binary_search. Reevaluate both ends each round:
// order and repeated calls matter for user-provided functions.
export function binary_search(
  fn: (x: number) => number,
  target: number,
  lower_bound: number,
  upper_bound: number,
  tolerance = 1e-4,
): number | undefined {
  if (
    ![target, lower_bound, upper_bound, tolerance].every(Number.isFinite) ||
    tolerance <= 0
  )
    throw new RangeError(
      "Expected finite search arguments and positive tolerance",
    );
  let left = lower_bound,
    right = upper_bound;
  const midpoint = () => {
    const sum = left + right;
    return Number.isFinite(sum) ? sum / 2 : left / 2 + right / 2;
  };
  let mid = midpoint(),
    rounds = 0;
  // Pure binary64 brackets can shrink from max to subnormal in fewer
  // than 2100 halvings. Bound repeated swaps from stateful callbacks.
  while (Math.abs(right - left) > tolerance) {
    if (++rounds > 4096) throw new RangeError("Nonconvergent search callback");
    const a = fn(left),
      b = fn(mid),
      c = fn(right);
    if (a === target) return left;
    if (c === target) return right;
    if (a <= target && c >= target) {
      if (mid === left || mid === right)
        throw new RangeError(
          "Search tolerance below floating point resolution",
        );
      if (b > target) right = mid;
      else left = mid;
    } else if (a > target && c < target) {
      [left, right] = [right, left];
    } else return undefined;
    mid = midpoint();
  }
  return mid;
}

export function poly_line_length(points: readonly NumericRow[]) {
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    if (!a || !b || a.length !== b.length)
      throw new RangeError("Expected rectangular polyline");
    length += get_dist(a, b);
  }
  return length;
}
export function angle_axis_from_quaternion([x, y, z, w]: Quaternion): readonly [
  number,
  Vec3,
] {
  const length = Math.hypot(x, y, z);
  if (!Number.isFinite(length) || !Number.isFinite(w) || (!length && !w))
    throw new RangeError("Invalid quaternion");
  const sign = (w || x || y || z) < 0 ? -1 : 1;
  return [
    2 * Math.atan2(length, Math.abs(w)),
    [(sign * x) / length, (sign * y) / length, (sign * z) / length],
  ];
}
type XY = readonly [number, number];
export function rotate_vector_2d([x, y]: XY, angle: number): XY {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  return [x * c - y * s, x * s + y * c];
}
export function get_unit_normal(v1: Vec3, v2: Vec3, tol = 1e-6) {
  const a = normalize(v1),
    b = normalize(v2),
    p = cross(a, b);
  if (get_norm(p) >= tol) return normalize(p);
  const n = cross(cross(a, OUT), a);
  return get_norm(n) < tol ? DOWN : normalize(n);
}
export function compass_directions(n = 4, start_vect: Vec3 = RIGHT) {
  if (!Number.isSafeInteger(n) || n === 0)
    throw new RangeError("Expected a nonzero direction count");
  return Array.from({ length: n }, (_, i) =>
    rotate_vector(start_vect, (i * TAU) / n),
  );
}
export function thick_diagonal(dim: number, thickness = 2) {
  if (!Number.isSafeInteger(dim) || dim < 0 || dim > 8192)
    throw new RangeError("Expected dimension 0..8192");
  return Array.from({ length: dim }, (_, i) =>
    Uint8Array.from({ length: dim }, (_, j) =>
      Number(Math.abs(i - j) < thickness),
    ),
  );
}
type ComplexPoint = { readonly real: number; readonly imag: number };
export function complex_to_R3(z: ComplexPoint): Vec3 {
  return [z.real, z.imag, 0];
}
export function R3_to_complex([real, imag]: Vec3): ComplexPoint {
  return { real, imag };
}
export function complex_func_to_R3_func(fn: (z: ComplexPoint) => ComplexPoint) {
  return (p: Vec3) => complex_to_R3(fn(R3_to_complex(p)));
}
export function center_of_mass(points: readonly Vec3[]): Vec3;
export function center_of_mass(points: readonly XY[]): XY;
export function center_of_mass(points: readonly NumericRow[]): number[];
export function center_of_mass(
  points: readonly NumericRow[],
): readonly number[] {
  const width = points[0]?.length ?? 3;
  const sum = Array<number>(width).fill(0);
  for (const row of points) {
    if (row.length !== width)
      throw new RangeError("Expected equal point dimensions");
    for (let i = 0; i < width; i++) sum[i] = element(sum, i) + element(row, i);
  }
  return sum.map((x) => x / points.length);
}
export function line_intersection(
  [a, b]: readonly [Vec3, Vec3],
  [c, d]: readonly [Vec3, Vec3],
): Vec3 {
  const u = sub(a, b),
    v = sub(c, d),
    det = cross2d(u, v);
  if (det === 0) throw new RangeError("Lines do not intersect");
  const p = cross2d(a, b),
    q = cross2d(c, d);
  return [(p * v[0] - q * u[0]) / det, (p * v[1] - q * u[1]) / det, 0];
}
export function line_intersects_path(
  a: Vec3 | XY,
  b: Vec3 | XY,
  path: readonly (Vec3 | XY)[],
) {
  const side = (p: Vec3 | XY, q: Vec3 | XY, r: Vec3 | XY) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  if (!path.length) throw new RangeError("Empty path");
  return path.some((d, i) => {
    const c = path[i - 1];
    return (
      !!c &&
      side(a, b, c) * side(a, b, d) < 0 &&
      side(c, d, a) * side(c, d, b) < 0
    );
  });
}
export function get_closest_point_on_line(a: Vec3, b: Vec3, p: Vec3): Vec3;
export function get_closest_point_on_line(a: XY, b: XY, p: XY): XY;
export function get_closest_point_on_line(
  a: NumericRow,
  b: NumericRow,
  p: NumericRow,
): number[];
export function get_closest_point_on_line(
  a: NumericRow,
  b: NumericRow,
  p: NumericRow,
): readonly number[] {
  if (a.length !== b.length || a.length !== p.length)
    throw new RangeError("Expected equal point dimensions");
  const v = Array.from(a, (x, i) => x - element(b, i));
  const w = Array.from(p, (x, i) => x - element(b, i));
  const t = clip(dot(w, v) / dot(v, v), 0, 1);
  return Array.from(a, (x, i) => t * x + (1 - t) * element(b, i));
}
export function get_winding_number(points: readonly (Vec3 | XY)[]) {
  let total = 0;
  for (const [i, p] of points.entries()) {
    const q = points[(i + 1) % points.length];
    if (!q) break;
    const delta = Math.atan2(q[1], q[0]) - Math.atan2(p[1], p[0]) + PI;
    total += (((delta % TAU) + TAU) % TAU) - PI;
  }
  return total / TAU;
}
export function boxes_are_disjoint(
  mins: readonly Vec3[],
  maxs: readonly Vec3[],
) {
  if (mins.length !== maxs.length)
    throw new RangeError("Mismatched box counts");
  if (mins.length < 2) return true;
  const dims = [0, 1, 2] as const;
  const spread = dims.map(
    (j) =>
      maxs.reduce((x, p) => Math.max(x, p[j]), -Infinity) -
      mins.reduce((x, p) => Math.min(x, p[j]), Infinity),
  );
  const max = Math.max(...spread),
    axis = spread.indexOf(max),
    thickness = 1e-6 * Math.max(max, 1);
  const boxes = mins
    .map((lo, i) => {
      const hi = maxs[i];
      if (!hi) throw new RangeError("Missing maximum");
      return { lo, hi: dims.map((j) => Math.max(hi[j], lo[j] + thickness)) };
    })
    .sort((a, b) => (a.lo[axis] ?? 0) - (b.lo[axis] ?? 0));
  let active: typeof boxes = [];
  for (const box of boxes) {
    active = active.filter(
      (other) => (other.hi[axis] ?? 0) > (box.lo[axis] ?? 0),
    );
    if (
      active.some((other) =>
        dims.every(
          (j) =>
            other.lo[j] < (box.hi[j] ?? 0) && box.lo[j] < (other.hi[j] ?? 0),
        ),
      )
    )
      return false;
    active.push(box);
  }
  return true;
}
export const clip = (a: number, min: number, max: number) =>
  a < min ? min : a > max ? max : a;
export function arr_clip<T extends number[] | Float32Array | Float64Array>(
  arr: T,
  min: number,
  max: number,
): T {
  arr.forEach((v, i) => (arr[i] = Math.min(max, Math.max(min, v))));
  return arr;
}
export function sigmoid(x: number): number;
export function sigmoid(x: Float64Array): Float64Array;
export function sigmoid(x: number | Float64Array): number | Float64Array {
  return typeof x === "number"
    ? 1 / (1 + Math.exp(-x))
    : x.map((v) => sigmoid(v));
}
export { fdiv } from "./simple-functions.js";
export function gen_choose(n: number, r: number) {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(r) || r < 0)
    throw new RangeError("Invalid binomial arguments");
  let result = 1n;
  for (let i = 1; i <= r; i++) {
    result = (result * (BigInt(n) - BigInt(i) + 1n)) / BigInt(i);
    if (!result) break;
    if (result > 9007199254740991n || result < -9007199254740991n)
      throw new RangeError("Combination exceeds safe integer range");
  }
  return Number(result);
}
export function choose(n: number, k: number) {
  if (n < 0 || k < 0 || !Number.isSafeInteger(n) || !Number.isSafeInteger(k))
    throw new RangeError("Expected nonnegative integers");
  return k > n ? 0 : gen_choose(n, Math.min(k, n - k));
}

export function outer_interpolate(
  start: NumericRow,
  end: NumericRow,
  alpha: NumericRow,
) {
  if (start.length !== end.length)
    throw new RangeError("Incompatible interpolation shapes");
  return Array.from(alpha, (t) =>
    Float64Array.from(start, (a, i) => interpolate(a, element(end, i), t)),
  );
}
export function set_array_by_interpolation(
  arr: Float64Array,
  a: NumericRow,
  b: NumericRow,
  alpha: number,
  interp: (x: number, y: number, t: number) => number = interpolate,
) {
  if (arr.length !== a.length || arr.length !== b.length)
    throw new RangeError("Incompatible interpolation shapes");
  arr.set(Float64Array.from(a, (v, i) => interp(v, element(b, i), alpha)));
  return arr;
}
export function diag_to_matrix([l, u]: XY, diag: readonly NumericRow[]) {
  const n = diag[0]?.length;
  if (
    n === undefined ||
    n > 4096 ||
    ![l, u].every((x) => Number.isSafeInteger(x) && x >= 0) ||
    diag.length !== l + u + 1 ||
    diag.some((row) => row.length !== n)
  )
    throw new RangeError("Invalid band dimensions (max 4096 columns)");
  const matrix = Array.from({ length: n }, () => new Float64Array(n));
  diag.forEach((row, i) =>
    row.forEach((x, j) => {
      const target = matrix[j + i - u];
      if (target) target[j] = x;
    }),
  );
  return matrix;
}
export function normalize_along_axis(
  matrix: readonly NumericRow[],
  axis: number,
) {
  const cols = matrix[0]?.length ?? 0;
  if (
    matrix.some((row) => row.length !== cols) ||
    ![-2, -1, 0, 1].includes(axis)
  )
    throw new RangeError("Expected rectangular matrix and valid axis");
  const rows = axis === 1 || axis === -1;
  const sums = new Float64Array(rows ? matrix.length : cols);
  matrix.forEach((row, i) =>
    row.forEach((x, j) => {
      const k = rows ? i : j;
      sums[k] = element(sums, k) + x * x;
    }),
  );
  // The pin broadcasts norms[:,None] even when summing columns.
  if (!rows && matrix.length !== cols && matrix.length !== 1 && cols !== 1)
    throw new RangeError("Cannot broadcast norm column");
  const n = matrix.length === 1 ? sums.length : matrix.length;
  return Array.from({ length: n }, (_, i) => {
    const norm = Math.sqrt(element(sums, sums.length === 1 ? 0 : i));
    const row = matrix[matrix.length === 1 ? 0 : i];
    if (!row) throw new RangeError("Missing matrix row");
    return Float64Array.from(row, (x) => x / (norm === 0 ? 1 : norm));
  });
}
