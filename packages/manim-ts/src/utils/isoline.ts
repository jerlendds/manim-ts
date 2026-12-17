/*! isosurfaces 0.1.2 — TypeScript adaptation of cell.py, point.py, isoline.py
MIT License

Copyright (c) 2024 Jared Hughes

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
import type { Vec3 } from "./math.js";
type Sample = { x: number; y: number; v: number };
type Four<T> = [T, T, T, T];
interface Cell {
  depth: number;
  points: Four<Sample>;
  children?: Four<Cell>;
}
interface Triangle {
  prev?: Triangle;
  next?: Triangle;
  hit?: Vec3;
  visited?: boolean;
}
type Pair = readonly [number, number];
/** Adaptive dual grid. Orient crossings with the positive region on the right. */
export function plot_isoline(
  fn: (x: number, y: number) => number,
  [x0, x1]: Pair,
  [y0, y1]: Pair,
  min_depth = 5,
  max_quads = 10000,
) {
  const tx = (x1 - x0) / 1000,
    ty = (y1 - y0) / 1000;
  if (!(tx > 0 && ty > 0 && Number.isFinite(tx + ty)))
    throw new RangeError("Invalid isoline bounds");
  if (
    !Number.isSafeInteger(min_depth) ||
    min_depth < 0 ||
    min_depth > 8 ||
    !Number.isSafeInteger(max_quads) ||
    max_quads < 1 ||
    max_quads > 65536
  )
    throw new RangeError("Expected depth 0..8 and quad budget 1..65536");
  const sample = (x: number, y: number): Sample => ({ x, y, v: fn(x, y) });
  const mid = (a: Sample, b: Sample) =>
    sample((a.x + b.x) / 2, (a.y + b.y) / 2);
  function cell(
    x: number,
    y: number,
    u: number,
    v: number,
    depth: number,
  ): Cell {
    return {
      depth,
      points: [sample(x, y), sample(u, y), sample(x, v), sample(u, v)],
    };
  }
  const root = cell(x0, y0, x1, y1, 0),
    queue = [root];
  let leaves = 1;
  const limit = Math.max(4 ** min_depth, max_quads);
  for (const c of queue) {
    if (leaves >= limit) break;
    const [a, , , b] = c.points;
    if (c.depth >= min_depth) {
      if (b.x - a.x < 10 * tx && b.y - a.y < 10 * ty) continue;
      if (
        c.points.every((p) => Number.isNaN(p.v)) ||
        c.points.every((p) => Math.sign(p.v) === Math.sign(a.v))
      )
        continue;
    }
    const x = (a.x + b.x) / 2,
      y = (a.y + b.y) / 2,
      d = c.depth + 1;
    c.children = [
      cell(a.x, a.y, x, y, d),
      cell(x, a.y, b.x, y, d),
      cell(a.x, y, x, b.y, d),
      cell(x, y, b.x, b.y, d),
    ];
    queue.push(...c.children);
    leaves += 3;
  }
  function intersect(a: Sample, b: Sample) {
    const k = -b.v / (a.v - b.v),
      l = a.v / (a.v - b.v);
    return sample(k * a.x + l * b.x, k * a.y + l * b.y);
  }
  function bisect(a: Sample, b: Sample): Sample | undefined {
    for (let i = 0; i < 64; i++) {
      if (Math.abs(b.x - a.x) < tx && Math.abs(b.y - a.y) < ty) {
        const p = intersect(a, b);
        // Reference checks abs(value < 1e200), not abs(value) < 1e200.
        return p.v === 0 ||
          (Math.sign(p.v - a.v) === Math.sign(b.v - p.v) && p.v < 1e200)
          ? p
          : undefined;
      }
      const m = mid(a, b);
      if (m.v === 0) return m;
      if (m.v > 0 === a.v > 0) a = m;
      else b = m;
    }
    throw new RangeError("Isoline bisection stagnated");
  }
  function dual(a: Sample, b: Sample) {
    if (a.v > 0 !== b.v > 0) return mid(a, b);
    const u = fn(0.99 * a.x + 0.01 * b.x, 0.99 * a.y + 0.01 * b.y),
      v = fn(0.01 * a.x + 0.99 * b.x, 0.01 * a.y + 0.99 * b.y);
    return u > 0 === v > 0 ? mid(a, b) : intersect({ ...a, v: u }, { ...b, v });
  }
  const triangles: Triangle[] = [],
    pending = new Map<string, Triangle>();
  function link(from: Triangle, to: Triangle, a: Sample, b: Sample) {
    const p = bisect(a, b);
    if (!p) return;
    from.next = to;
    from.hit = [p.x, p.y, 0];
    to.prev = from;
  }
  function fan(outer: Four<Sample>, center: Sample) {
    const faces: Four<Triangle> = [{}, {}, {}, {}];
    for (const i of [1, 2, 3, 0] as const) {
      const j = (i + 1) % 4,
        k = (i + 3) % 4;
      const x = outer[i],
        y = outer[j],
        face = faces[i],
        next = faces[j],
        prev = faces[k];
      if (!y || !next || !prev) throw new Error("Invalid fan");
      if (center.v > 0 && y.v <= 0) link(face, next, center, y);
      if (x.v > 0 && center.v <= 0) link(face, prev, x, center);
      if (!((y.v > 0 && x.v <= 0) || (x.v > 0 && y.v <= 0))) continue;
      const key = x.x + y.x + ":" + (x.y + y.y);
      const other = pending.get(key);
      if (!other) pending.set(key, face);
      else {
        pending.delete(key);
        if (y.v > 0) link(face, other, y, x);
        else link(other, face, x, y);
      }
    }
    triangles.push(...faces);
  }
  function boundary(a: Cell, b: Cell, horizontal: boolean) {
    const l = a.children,
      r = b.children;
    if (l || r) {
      boundary(l?.[horizontal ? 1 : 2] ?? a, r?.[0] ?? b, horizontal);
      boundary(l?.[3] ?? a, r?.[horizontal ? 2 : 1] ?? b, horizontal);
      return;
    }
    const left = mid(a.points[0], a.points[3]),
      right = mid(b.points[0], b.points[3]);
    const [u, v] = horizontal
      ? a.depth < b.depth
        ? [b.points[2], b.points[0]]
        : [a.points[3], a.points[1]]
      : a.depth < b.depth
        ? [b.points[0], b.points[1]]
        : [a.points[2], a.points[3]];
    fan([u, right, v, left], dual(u, v));
  }
  function visit(c: Cell) {
    if (!c.children) return;
    c.children.forEach(visit);
    const [a, b, d, e] = c.children;
    boundary(a, b, true);
    boundary(d, e, true);
    boundary(a, d, false);
    boundary(b, e, false);
  }
  visit(root);
  const curves: Vec3[][] = [];
  for (const first of triangles) {
    if (first.visited || !first.next) continue;
    let current: Triangle | undefined = first,
      closed = false,
      n = 0;
    while (current.prev) {
      current = current.prev;
      if (current === first) {
        closed = true;
        break;
      }
      if (++n > triangles.length)
        throw new Error("Inconsistent isoline adjacency");
    }
    const curve: Vec3[] = [];
    while (current && !current.visited) {
      if (current.hit) curve.push(current.hit);
      current.visited = true;
      current = current.next;
    }
    if (closed && curve[0]) curve.push(curve[0]);
    if (curve.length) curves.push(curve);
  }
  return curves;
}
