// Vertex-stage equivalent of surface_mesh.wgsl / finalize_color.wgsl.
// Grid normals here are the shader's clamped differences, not np.gradient.
import {
  cross,
  dot,
  get_norm,
  mul,
  normalize,
  sub,
  type Vec3,
} from "../utils/math.js";
import type { Surface } from "../mobject/types/surface.js";
type Color = readonly [number, number, number, number];

export function addLight(
  color: Color,
  p: Vec3,
  n: Vec3,
  shading: Vec3,
  camera: Vec3,
  light: Vec3,
): Color {
  const [reflectiveness, gloss, shadow] = shading;
  if (!reflectiveness && !gloss && !shadow) return color;
  const l = normalize(sub(light, p)),
    v = normalize(sub(camera, p));
  const cosine = dot(l, n);
  const reflection = sub(mul(n, 2 * cosine), l);
  const bright =
    Math.max(cosine, 0) * reflectiveness +
    gloss * Math.exp(-3 * (1 - dot(reflection, v)) ** 2);
  const attenuate = 1 - Math.max(-cosine, 0) * shadow;
  const channel = (c: number) => (c + (1 - c) * bright) * attenuate;
  return [channel(color[0]), channel(color[1]), channel(color[2]), color[3]];
}

export function expandSurface(
  m: Surface,
  clip: (p: Vec3) => readonly [number, number, number, number],
  camera: Vec3,
  light: Vec3,
  reserve: (vertices: number, stride?: number) => void,
  uv?: (i: number) => readonly [number, number],
) {
  const points = m.get_points(),
    [rows, cols] = m.get_resolution();
  const grid = rows !== 0;
  if (
    grid
      ? rows * cols !== points.length || rows < 1 || cols < 1
      : points.length % 3 !== 0
  )
    throw new RangeError("Surface topology does not match records");
  const count = grid ? 6 * (rows - 1) * (cols - 1) : points.length;
  const stride = uv || m.clip_planes.length ? 16 : 12;
  reserve(count, stride * 4);
  const out = new Float32Array(count * stride);
  if (!count) return out;
  const at = (i: number) => {
    const p = points[i];
    if (!p) throw new RangeError("Missing surface record");
    return p;
  };
  function normal(i: number) {
    if (!grid) {
      const a = i - (i % 3);
      return normalize(cross(sub(at(a + 1), at(a)), sub(at(a + 2), at(a))));
    }
    const u = Math.floor(i / cols),
      v = i % cols;
    const p = (r: number, c: number) =>
      at(
        Math.max(0, Math.min(rows - 1, r)) * cols +
          Math.max(0, Math.min(cols - 1, c)),
      );
    const du = (c: number) => sub(p(u + 1, c), p(u - 1, c));
    const dv = (r: number) => sub(p(r, v + 1), p(r, v - 1));
    const step = (delta: (k: number) => Vec3, k: number) => {
      let d = delta(k);
      if (get_norm(d) < 1e-8) d = delta(k + 1);
      if (get_norm(d) < 1e-8) d = delta(k - 1);
      return d;
    };
    return normalize(cross(step(du, v), step(dv, u)));
  }
  const program = m.get_color_program();
  const vertices = new Float32Array(points.length * stride);
  for (const [i, p] of points.entries()) {
    vertices.set(clip(p), i * stride);
    if (uv) {
      vertices.set(p, i * stride + 4);
      vertices[i * stride + 7] = m.get_rgba(i)[3];
      vertices.set(normal(i), i * stride + 8);
      vertices.set(uv(i), i * stride + 12);
      continue;
    }
    const base = m.get_rgba(i),
      n = normal(i);
    vertices.set(
      addLight(program?.(base, p, n) ?? base, p, n, m.shading, camera, light),
      i * stride + 4,
    );
    vertices[i * stride + 10] = 3;
    if (m.clip_planes.length)
      vertices.set(m.clip_distances(p), i * stride + 12);
  }
  let offset = 0;
  function emit(i: number) {
    out.set(vertices.subarray(i * stride, (i + 1) * stride), offset);
    offset += stride;
  }
  function triangle(first: number) {
    if (!grid) {
      emit(first);
      emit(first + 1);
      emit(first + 2);
      return;
    }
    const base = Math.floor(first / 6);
    if (first % 6 === 0) {
      emit(base);
      emit(base + cols);
      emit(base + 1);
    } else {
      emit(base + 1);
      emit(base + cols);
      emit(base + cols + 1);
    }
  }
  if (m.sort_to_camera || !m.is_opaque()) {
    const [firsts, centers] = m.get_triangles();
    const order = centers.map((center, i) => {
      const delta = sub(center, camera),
        first = firsts[i];
      if (first === undefined) throw new RangeError("Missing triangle");
      return { first, distance: dot(delta, delta) };
    });
    order.sort((a, b) => b.distance - a.distance);
    for (const { first } of order) triangle(first);
  } else if (grid) {
    for (let u = 0; u < rows - 1; u++)
      for (let v = 0; v < cols - 1; v++) {
        const first = 6 * (u * cols + v);
        triangle(first);
        triangle(first + 3);
      }
  } else return vertices;
  if (offset !== out.length)
    throw new RangeError("Incomplete surface triangles");
  return out;
}
