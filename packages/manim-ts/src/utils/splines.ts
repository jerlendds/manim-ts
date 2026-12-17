// ManimGL utils/bezier.py. Coordinates are float64 xyz tuples, no input mutation.
import {
  type Vec3,
  add,
  sub,
  mul,
  midpoint,
  ORIGIN,
  matvec,
  transpose,
  z_to_vector,
  cross,
  cross2d,
  get_dist,
  bezier,
  get_quadratic_approximation_of_cubic,
} from "./math.js";

function at<T>(p: readonly T[], i: number): T {
  const value = p.at(i);
  if (value === undefined) throw new RangeError("Missing spline anchor");
  return value;
}
function check(points: readonly Vec3[]) {
  if (!points.every((p) => p.every(Number.isFinite)))
    throw new RangeError("Nonfinite spline anchor");
}
export function is_closed(points: readonly Vec3[]) {
  const first = at(points, 0),
    last = at(points, -1);
  return first.every(
    (v, i) => Math.abs(v - at(last, i)) <= 1e-8 + 1e-5 * Math.abs(at(last, i)),
  );
}
/** Always return a list; Python broadcasts one vector for one or two inputs. */
export function approx_smooth_quadratic_bezier_handles(
  p: readonly Vec3[],
): Vec3[] {
  check(p);
  if (p.length === 1) return [[...at(p, 0)]];
  if (p.length === 2) return [midpoint(at(p, 0), at(p, 1))];
  const closed = is_closed(p);
  const local = (i: number, j: number, k: number) =>
    sub(add(mul(at(p, i), 0.25), at(p, j)), mul(at(p, k), 0.25));
  return p.slice(1).map((_, i) => {
    const right =
      i + 2 < p.length
        ? local(i, i + 1, i + 2)
        : closed
          ? local(-2, -1, 1)
          : local(-1, -2, -3);
    const left =
      i > 0
        ? local(i + 1, i, i - 1)
        : closed
          ? local(1, 0, -2)
          : local(0, 1, 2);
    return midpoint(right, left);
  });
}

// Open case: keep the original interleaved two-handle equations. Eliminating
// every second handle first changes rounding and can switch the inflection
// branch during cubic reduction. Two subdiagonals and one superdiagonal
// become at most three superdiagonals with partial pivoting.
function openHandles(points: readonly Vec3[]): [Vec3[], Vec3[]] {
  const size = 2 * (points.length - 1);
  const matrix = new Float64Array(6 * size);
  const rhs: Vec3[] = [];
  const index = (i: number, j: number) => 6 * i + 2 + (j - i);
  const get = (i: number, j: number) => {
    const v = matrix[index(i, j)];
    if (v === undefined) throw new RangeError("Invalid band index");
    return v;
  };
  for (let i = 0; i < size; i++) {
    matrix[index(i, i)] = i % 2 === 0 || i === size - 1 ? 2 : 1;
    if (i < size - 1) matrix[index(i, i + 1)] = i % 2 ? 1 : -1;
    if (i > 0 && i % 2 === 0) {
      matrix[index(i, i - 2)] = 1;
      matrix[index(i, i - 1)] = -2;
    }
    if (i === size - 1) matrix[index(i, i - 1)] = -1;
    rhs.push(
      i === 0
        ? at(points, 0)
        : i === size - 1
          ? at(points, -1)
          : i % 2
            ? mul(at(points, (i + 1) / 2), 2)
            : ORIGIN,
    );
  }
  for (let i = 0; i < size; i++) {
    let pivot = i;
    for (let j = i + 1; j < Math.min(i + 3, size); j++)
      if (Math.abs(get(j, i)) > Math.abs(get(pivot, i))) pivot = j;
    if (pivot !== i) {
      for (let k = i; k < Math.min(i + 4, size); k++) {
        const tmp = get(i, k);
        matrix[index(i, k)] = get(pivot, k);
        matrix[index(pivot, k)] = tmp;
      }
      const tmp = at(rhs, i);
      rhs[i] = at(rhs, pivot);
      rhs[pivot] = tmp;
    }
    const inverse = 1 / get(i, i);
    for (let j = i + 1; j < Math.min(size, i + 3); j++) {
      const factor = get(j, i) * inverse;
      for (let k = i + 1; k < Math.min(i + 4, size); k++)
        matrix[index(j, k)] = get(j, k) - factor * get(i, k);
      rhs[j] = sub(at(rhs, j), mul(at(rhs, i), factor));
    }
  }
  for (let i = size - 1; i >= 0; i--) {
    const [x, y, z] = at(rhs, i),
      d = get(i, i);
    const v: Vec3 = [x / d, y / d, z / d];
    rhs[i] = v;
    for (let j = i - 1; j >= Math.max(0, i - 3); j--)
      rhs[j] = sub(at(rhs, j), mul(v, get(j, i)));
  }
  check(rhs);
  return [rhs.filter((_, i) => i % 2 === 0), rhs.filter((_, i) => i % 2 === 1)];
}

// Eliminate the second handles via y[i]=2*p[i+1]-x[i+1].
// The interior equations become x[i-1]+4*x[i]+x[i+1]=4*p[i]+2*p[i+1].
// For closed paths remove the two corner entries as one rank-one update
// (e0+eLast)(e0+eLast)^T, solving the correction in the same Thomas sweep.
export function get_smooth_cubic_bezier_handle_points(
  points: readonly Vec3[],
): [Vec3[], Vec3[]] {
  check(points);
  const n = points.length - 1;
  if (n < 1) return [[], []];
  const first = at(points, 0),
    closed = is_closed(points);
  if (!closed) return openHandles(points);
  // Closed 2x2 case: overlapping index assignments in the reference.
  if (n === 1) return [[mul(first, 4 / 3)], [mul(first, 2 / 3)]];
  const x: Vec3[] = [],
    inverse: number[] = [],
    z: number[] = [];
  for (let i = 0; i < n; i++) {
    const end = i === n - 1,
      diag = !i || end ? 3 : 4;
    const rhs = add(
      mul(at(points, i), 4),
      mul(end ? first : at(points, i + 1), 2),
    );
    const inv = 1 / (diag - (i ? at(inverse, i - 1) : 0));
    inverse.push(inv);
    x.push(mul(i ? sub(rhs, at(x, i - 1)) : rhs, inv));
    z.push((Number(!i || end) - (i ? at(z, i - 1) : 0)) * inv);
  }
  for (let i = n - 2; i >= 0; i--) {
    x[i] = sub(at(x, i), mul(at(x, i + 1), at(inverse, i)));
    z[i] = at(z, i) - at(z, i + 1) * at(inverse, i);
  }
  {
    const correction = mul(
      add(at(x, 0), at(x, -1)),
      1 / (1 + at(z, 0) + at(z, -1)),
    );
    for (let i = 0; i < n; i++) x[i] = sub(at(x, i), mul(correction, at(z, i)));
  }
  const y = x.map((_, i) => {
    if (i === n - 1) return sub(mul(first, 2), at(x, 0));
    return sub(mul(at(points, i + 1), 2), at(x, i + 1));
  });
  check(x);
  check(y);
  return [x, y];
}
type Cubic = [Vec3, Vec3, Vec3, Vec3];
function cubics(points: readonly Vec3[]): Cubic[] {
  const [x, y] = get_smooth_cubic_bezier_handle_points(points);
  return x.map((h, i) => [at(points, i), h, at(y, i), at(points, i + 1)]);
}
/** Five explicit controls per cubic, retaining duplicated join anchors. */
export function get_smooth_quadratic_bezier_path_through(
  points: readonly Vec3[],
): Vec3[] {
  return cubics(points).flatMap((c) =>
    get_quadratic_approximation_of_cubic(...c),
  );
}

const xy = ([x, y]: Vec3): Vec3 => [x, y, 0];
const norm = ([x, y]: Vec3) => Math.hypot(x, y);
// A cubic error curve with both ends zero lies in the control polygon.
// Bisect only ambiguous hulls. 64 levels is the reference fit-test bound.
function within([a, b, c, d]: Cubic, limit: number, depth = 0): boolean {
  if (norm(b) <= limit && norm(c) <= limit) return true;
  const l = midpoint(a, b),
    r = midpoint(c, d),
    h = midpoint(b, c);
  const u = midpoint(l, h),
    v = midpoint(h, r),
    m = midpoint(u, v);
  return (
    norm(m) <= limit &&
    (depth === 64 ||
      (within([a, l, u, m], limit, depth + 1) &&
        within([m, v, r, d], limit, depth + 1)))
  );
}
function single([a, b, c, d]: Cubic, tol: number): Vec3 | undefined {
  const ab = sub(b, a),
    cd = sub(d, c),
    det = cross2d(ab, cd);
  if (!det && !(norm(sub(b, c)) === 0 && (!norm(ab) || !norm(cd)))) return;
  const q = det ? add(c, mul(cd, cross2d(ab, sub(a, c)) / det)) : b;
  // Compare the degree-elevated quadratic to the cubic.
  const e1 = sub(add(a, mul(sub(q, a), 2 / 3)), b),
    e2 = sub(add(d, mul(sub(q, d), 2 / 3)), c);
  return within([ORIGIN, e1, e2, ORIGIN], tol) ? q : undefined;
}
// fontTools cu2qu 4.69.1 bases its subdivision count on maximum
// parametric error divided by cubic third-difference magnitude.
// First-piece extremum: u²(1+g-u) at 2(1+g)/3. Interior extremum:
// c+c*v-v³ at sqrt(c/3). The final pieces mirror the first ones.
function pieceCount(difference: number, tol: number) {
  for (let n = 2; n <= 100; n++) {
    const g = (n - 2) / (4 * (n - 1)),
      c = (n - 3) / (4 * (n - 1));
    const error = Math.max(
      (4 / 27) * (1 + g) ** 3,
      c > 0 ? c + 2 * (c / 3) ** 1.5 : 0,
    );
    if (difference <= tol * (n ** 3 / error)) return n;
  }
  throw new RangeError("Cubic fit exceeds 100 quadratics");
}
function fit(cubic: Cubic): Vec3[] {
  const tol = get_dist(cubic[0], cubic[3]) * 0.1;
  const [a, b, c, d] = [xy(cubic[0]), xy(cubic[1]), xy(cubic[2]), xy(cubic[3])];
  const difference = norm(sub(add(sub(d, mul(c, 3)), mul(b, 3)), a));
  const handle = difference <= 21 * tol ? single([a, b, c, d], tol) : undefined;
  if (handle) return [handle, d];
  const n = pieceCount(difference, tol);
  // cu2qu returns n off-curve controls with *implied* midpoints. ManimGL
  // rejects even-length results, but keeps odd ones verbatim.
  if (n % 2 === 0)
    return get_quadratic_approximation_of_cubic(...cubic)
      .slice(1)
      .map(xy);
  const position = bezier([a, b, c, d]),
    slope = bezier([sub(b, a), sub(c, b), sub(d, c)]);
  const out: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const u = i / n,
      v = (i + 1) / n,
      t = i / (n - 1);
    const left = add(position(u), mul(slope(u), 1.5 / n)),
      right = sub(position(v), mul(slope(v), 1.5 / n));
    out.push(add(left, mul(sub(right, left), t)));
  }
  out.push(d);
  return out;
}
export function smooth_quadratic_path(anchors: readonly Vec3[]): Vec3[] {
  check(anchors);
  if (anchors.length < 2) return anchors.slice();
  const a = at(anchors, 0),
    b = at(anchors, 1);
  if (anchors.length === 2) return [a, midpoint(a, b), b];
  const flat = anchors.every((p) => p[2] === 0);
  const rotation = flat
    ? undefined
    : z_to_vector(cross(sub(at(anchors, 2), b), sub(b, a)));
  const inv = rotation && transpose(rotation);
  const rotated = inv ? anchors.map((p) => matvec(inv, p)) : anchors;
  const shift: Vec3 = [0, 0, at(rotated, 0)[2]];
  const points = rotated.map((p) => sub(p, shift));
  const path = [xy(at(points, 0)), ...cubics(points).flatMap(fit)];
  return rotation ? path.map((p) => matvec(rotation, add(p, shift))) : path;
}
