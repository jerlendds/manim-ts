// Rectangular minimum-cost assignment for StringMobject. Successive shortest
// augmenting paths with dual potentials, Euclidean distances (not squared).
import { get_dist, type Vec3 } from "../../utils/math.js";

function at<T>(values: ArrayLike<T>, i: number): T {
  const value = values[i];
  if (value === undefined) throw new RangeError("Invalid assignment index");
  return value;
}
export function glyphAssignment(
  original: readonly Vec3[],
  labelled: readonly Vec3[],
) {
  if (!original.length || !labelled.length) return [];
  if (
    original.length === labelled.length &&
    original.every((p, i) => get_dist(p, at(labelled, i)) === 0)
  )
    return original.map((_, i) => i);
  const transpose = original.length > labelled.length;
  const left = transpose ? labelled : original,
    right = transpose ? original : labelled;
  const n = left.length,
    m = right.length;
  if (m > 16384 || n * m > 32_000_000)
    throw new RangeError("Glyph assignment exceeds layout budget");
  // Column zero is a sentinel. Every other column owns at most one row.
  const owner = new Int32Array(m + 1),
    predecessor = new Int32Array(m + 1);
  const u = new Float64Array(n + 1),
    v = new Float64Array(m + 1);
  // Match scipy.optimize.linear_sum_assignment (SciPy 1.18.1,
  // rectangular_lsap): the order of tied free columns is observable when
  // the same outline appears multiple times. Use a shrinking permutation
  // rather than scanning the unused columns in their original order.
  const distance = new Float64Array(m + 1);
  const columns = new Int32Array(m);
  let budget = 64_000_000;
  for (let row = 1; row <= n; row++) {
    owner[0] = row;
    distance.fill(Infinity);
    for (let k = 0; k < m; k++) columns[k] = m - k;
    let column = 0,
      available = m,
      cost = 0;
    do {
      if ((budget -= available) < 0)
        throw new RangeError("Glyph assignment exceeds search budget");
      const i = at(owner, column),
        point = at(left, i - 1);
      let best = Infinity,
        slot = -1;
      for (let k = 0; k < available; k++) {
        const j = at(columns, k);
        const candidate =
          cost + get_dist(point, at(right, j - 1)) - at(u, i) - at(v, j);
        if (!Number.isFinite(candidate))
          throw new RangeError("Nonfinite glyph distance");
        if (candidate < at(distance, j)) {
          distance[j] = candidate;
          predecessor[j] = column;
        }
        const d = at(distance, j);
        if (d < best || (d === best && owner[j] === 0)) {
          slot = k;
          best = d;
        }
      }
      cost = best;
      column = at(columns, slot);
      // The suffix records settled columns for the dual update.
      columns[slot] = at(columns, --available);
      columns[available] = column;
    } while (owner[column] !== 0);
    // Update once per augmentation. Repeatedly subtracting the successive
    // minima instead changes close ties through floating-point cancellation.
    u[row] = at(u, row) + cost;
    for (let k = available; k < m; k++) {
      const j = at(columns, k),
        i = at(owner, j),
        delta = cost - at(distance, j);
      v[j] = at(v, j) - delta;
      if (i) u[i] = at(u, i) + delta;
    }
    do {
      const previous = at(predecessor, column);
      owner[column] = at(owner, previous);
      column = previous;
    } while (column !== 0);
  }
  const indices: number[] = [];
  for (let j = 1; j <= m; j++) {
    const i = at(owner, j);
    if (!i) continue;
    if (transpose) indices.push(i - 1);
    else indices[i - 1] = j - 1;
  }
  return indices;
}
