import { SurfaceDrawing } from "../../renderer/drawing.js";
import {
  COMMON_UNIFORMS,
  uniform_block_dtype,
  type Uniforms,
} from "../../renderer/shader-source.js";
// Adapted from manimlib/mobject/{types/surface,three_dimensions}.py (MIT).
import { Mobject, type Style } from "../mobject.js";
import { GREY } from "../../constants.js";
import {
  add,
  mul,
  sub,
  normalize,
  cross,
  get_norm,
  interpolate,
  integer_interpolate,
  PI,
  TAU,
  OUT,
  z_to_vector,
  matvec,
  type Vec3,
} from "../../utils/math.js";

type Pair = readonly [number, number];
/** Last-axis norm with the reduced dimension retained. */
export function norms_along_axis(vectors: readonly Vec3[]): [number][] {
  return vectors.map((v) => [get_norm(v)]);
}
type RGBA = readonly [number, number, number, number];
type UVFunction = (u: number, v: number) => Vec3;
export interface SurfaceOptions extends Style {
  u_range?: Pair;
  v_range?: Pair;
  resolution?: Pair;
  preferred_creation_axis?: 0 | 1;
  shading?: Vec3;
  sort_to_camera?: boolean;
}

function at<T>(arr: readonly T[], i: number): T {
  const value = arr[i];
  if (value === undefined) throw new RangeError("Invalid surface record index");
  return value;
}
function dimensions(size: Pair): Pair {
  if (
    size.length !== 2 ||
    size.some((n) => !Number.isSafeInteger(n) || n < 1) ||
    size[0] * size[1] > 1_000_000
  )
    throw new RangeError(
      "Surface resolution requires positive dimensions with at most 1M samples",
    );
  return Object.freeze([...size] as const);
}
function sample([lo, hi]: Pair, count: number, i: number) {
  return count === 1
    ? lo
    : i === count - 1
      ? hi
      : lo + i * ((hi - lo) / (count - 1));
}
function blend(p: Vec3, q: Vec3, t: number): Vec3 {
  return add(mul(p, 1 - t), mul(q, t));
}
function bilinear<T>(
  data: readonly T[],
  nv: number,
  u: number,
  v: number,
  lerp: (a: T, b: T, t: number) => T,
) {
  const i = Math.floor(u) * nv,
    j = Math.ceil(u) * nv,
    k = Math.floor(v),
    l = Math.ceil(v);
  const col = (n: number) => lerp(at(data, i + n), at(data, j + n), u % 1);
  return lerp(col(k), col(l), v % 1);
}

/** Row-major u,v records with v varying fastest. UV lookup samples stored,
 * transformed positions, never the original parametric function. */
const surfaceLayout = uniform_block_dtype(...COMMON_UNIFORMS, [
  "resolution",
  2,
]);
export class Surface extends Mobject {
  override get drawing_class(): typeof SurfaceDrawing {
    return SurfaceDrawing;
  }
  override readonly shader_file: string = "surface.wgsl";
  override readonly verts_per_record: number = 6;
  protected static override readonly initialization: "surface" | "manual" =
    "surface";
  protected override get uniform_layout() {
    return surfaceLayout;
  }
  override get_uniforms() {
    return super.get_uniforms().set("resolution", this.resolution);
  }
  protected override apply_specific_uniforms(u: Uniforms) {
    this.set_resolution([
      u.component("resolution"),
      u.component("resolution", 1),
    ]);
  }

  readonly u_range: Pair;
  readonly v_range: Pair;
  private shape: Pair;
  readonly preferred_creation_axis: 0 | 1;
  sort_to_camera: boolean;
  constructor(
    options: SurfaceOptions = {},
    private readonly mapping?: UVFunction,
  ) {
    const {
      u_range = [0, 1],
      v_range = [0, 1],
      resolution = [101, 101],
      preferred_creation_axis = 1,
      sort_to_camera = false,
      shading = [0.3, 0.2, 0.4],
      ...style
    } = options;
    super({ color: GREY, depth_test: true, shading, ...style });
    this.shape = dimensions(resolution);
    if (
      u_range.length !== 2 ||
      v_range.length !== 2 ||
      shading.length !== 3 ||
      ![...u_range, ...v_range, ...shading].every(Number.isFinite) ||
      ![0, 1].includes(preferred_creation_axis)
    )
      throw new RangeError("Invalid surface parameters");
    this.u_range = Object.freeze([...u_range] as const);
    this.v_range = Object.freeze([...v_range] as const);
    this.sort_to_camera = sort_to_camera;
    this.preferred_creation_axis = preferred_creation_axis;
    if (new.target.initialization === "surface") this.initialize_mobject();
  }
  get resolution() {
    return this.shape;
  }
  get_resolution() {
    return this.shape;
  }
  set_resolution(size: Pair) {
    // Loose triangle records use the zero-resolution shader sentinel, not a UV grid.
    this.shape =
      size.length === 2 && size[0] === 0 && size[1] === 0
        ? Object.freeze([0, 0] as const)
        : dimensions(size);
    return this;
  }
  has_grid() {
    const [nu, nv] = this.shape;
    return nu > 1 && nv > 1 && nu * nv === this.get_num_points();
  }
  uv_func(u: number, v: number): Vec3 {
    return this.mapping ? this.mapping(u, v) : [u, v, 0];
  }
  get_uv_grid(): Pair[][] {
    const [nu, nv] = this.shape;
    return Array.from({ length: nu }, (_, i) =>
      Array.from(
        { length: nv },
        (_, j) =>
          [sample(this.u_range, nu, i), sample(this.v_range, nv, j)] as const,
      ),
    );
  }
  override init_points() {
    const points = this.get_uv_grid().flatMap((row) =>
      row.map(([u, v]) => this.uv_func(u, v)),
    );
    if (
      points.some(
        (p) =>
          p.length !== 3 || p.some((x) => !Number.isFinite(Math.fround(x))),
      )
    )
      throw new RangeError("Invalid surface point");
    this.set_points(points);
  }
  uv_to_point(u: number, v: number) {
    const [nu, nv] = this.shape;
    if (nu === 0 || this.points.length !== nu * nv)
      throw new RangeError("Surface resolution mismatch");
    const coord = (x: number, [a, b]: Pair, n: number) => {
      if (a === b || !Number.isFinite(x))
        throw new RangeError("Undefined UV coordinate");
      return Math.max(0, Math.min(1, (x - a) / (b - a))) * (n - 1);
    };
    return bilinear(
      this.points,
      nv,
      coord(u, this.u_range, nu),
      coord(v, this.v_range, nv),
      blend,
    );
  }
  get_rgba(index: number): RGBA {
    return at(this.colors, index);
  }
  color_by_uv_function(fn: (u: number, v: number) => string) {
    if (!this.shape[0]) throw new RangeError("Loose triangles have no UV grid");
    const color = (u: number, v: number, index: number): RGBA => {
      const hex = fn(u, v);
      if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new TypeError("Expected #RRGGBB");
      const channel = (i: number) =>
        Math.fround(parseInt(hex.slice(i, i + 2), 16) / 255);
      return [channel(1), channel(3), channel(5), this.get_rgba(index)[3]];
    };
    this.colors = this.get_uv_grid().flatMap((row, i) =>
      row.map(([u, v], j) => color(u, v, i * this.shape[1] + j)),
    );
    return this;
  }
  resample(resolution: Pair) {
    const size = dimensions(resolution);
    const [nu, nv] = this.shape,
      [rows, cols] = size;
    if (nu === 0 || this.points.length !== nu * nv)
      throw new RangeError("Surface resolution mismatch");
    const colors: RGBA[] = [],
      points: Vec3[] = [];
    const rgba = (a: RGBA, b: RGBA, t: number): RGBA => [
      interpolate(a[0], b[0], t),
      interpolate(a[1], b[1], t),
      interpolate(a[2], b[2], t),
      interpolate(a[3], b[3], t),
    ];
    for (let i = 0; i < rows; i++)
      for (let j = 0; j < cols; j++) {
        const u = sample([0, nu - 1], rows, i),
          v = sample([0, nv - 1], cols, j);
        points.push(bilinear(this.points, nv, u, v, blend));
        const [r, g, b, a] = bilinear(this.colors, nv, u, v, rgba);
        colors.push([
          Math.fround(r),
          Math.fround(g),
          Math.fround(b),
          Math.fround(a),
        ]);
      }
    this.set_points(points);
    this.colors = colors;
    this.shape = size;
    return this;
  }
  override align_points(other: Mobject) {
    if (
      !(other instanceof Surface) ||
      !this.has_grid() ||
      !other.has_grid() ||
      this.shape.every((n, i) => other.shape[i] === n)
    )
      return super.align_points(other);
    const size: Pair = [
      Math.max(this.shape[0], other.shape[0]),
      Math.max(this.shape[1], other.shape[1]),
    ];
    this.resample(size);
    other.resample(size);
    return this;
  }
  protected override copy_data(other: Mobject) {
    if (!(other instanceof Surface)) throw new TypeError("Expected Surface");
    super.copy_data(other);
    this.shape = other.shape;
    this.sort_to_camera = other.sort_to_camera;
  }
  min_opacity() {
    return this.colors.length
      ? this.colors.reduce((a, c) => Math.min(a, c[3]), Infinity)
      : 1;
  }
  is_opaque() {
    return this.min_opacity() >= 1;
  }
  set_sort_to_camera(sort = true) {
    for (const m of this.get_family())
      if (m instanceof Surface) m.sort_to_camera = sort;
    return this;
  }
  always_sort_to_camera(_camera?: unknown) {
    return this.set_sort_to_camera();
  }
  get_triangles(): readonly [number[], Vec3[]] {
    const firsts: number[] = [],
      middles: Vec3[] = [];
    const emit = (first: number, a: number, b: number, c: number) => {
      firsts.push(first);
      middles.push(
        mul(
          add(add(at(this.points, a), at(this.points, b)), at(this.points, c)),
          1 / 3,
        ),
      );
    };
    if (!this.has_grid()) {
      for (let i = 0; i + 2 < this.points.length; i += 3)
        emit(i, i, i + 1, i + 2);
    } else {
      const [nu, nv] = this.shape;
      for (const second of [false, true])
        for (let i = 0; i < nu - 1; i++)
          for (let j = 0; j < nv - 1; j++) {
            const n = i * nv + j;
            if (second) emit(6 * n + 3, n + 1, n + nv, n + nv + 1);
            else emit(6 * n, n, n + nv, n + 1);
          }
    }
    return [firsts, middles];
  }
  get_unit_normals() {
    if (!this.has_grid()) throw new RangeError("Expected surface grid");
    const [nu, nv] = this.shape;
    const tangents = (
      stride: number,
      count: number,
      across: number,
      other: number,
    ) => {
      let values = this.points.map((_, i) => {
        const j = Math.floor(i / stride) % count,
          lo = j === 0 ? i : i - stride,
          hi = j === count - 1 ? i : i + stride;
        return mul(
          sub(at(this.points, hi), at(this.points, lo)),
          stride / (hi - lo),
        );
      });
      // np.roll uses the previous pass, not already-replaced neighbours.
      for (const offset of [1, -1])
        values = values.map((p, i) => {
          if (get_norm(p) >= 1e-8) return p;
          const j = Math.floor(i / across) % other;
          return at(values, i + (((j + offset + other) % other) - j) * across);
        });
      return values;
    };
    const du = tangents(nv, nu, 1, nv),
      dv = tangents(1, nv, nv, nu);
    return du.map((t, i) => normalize(cross(t, at(dv, i))));
  }
  get_partial_points_array(
    points: readonly Vec3[],
    a: number,
    b: number,
    resolution: readonly [number, number, 3],
    axis: 0 | 1,
  ): readonly Vec3[];
  get_partial_points_array(
    points: readonly Pair[],
    a: number,
    b: number,
    resolution: readonly [number, number, 2],
    axis: 0 | 1,
  ): readonly Pair[];
  get_partial_points_array(
    points: readonly (Vec3 | Pair)[],
    a: number,
    b: number,
    resolution: readonly [number, number, 2 | 3],
    axis: 0 | 1,
  ): readonly (Vec3 | Pair)[] {
    if (!points.length) return points;
    const [rows, cols, width] = resolution;
    if (
      ![0, 1].includes(axis) ||
      ![rows, cols].every((n) => Number.isSafeInteger(n) && n > 0) ||
      rows * cols !== points.length ||
      resolution[axis] < 2 ||
      points.some((p) => p.length !== width)
    )
      throw new RangeError("Invalid surface partial grid");
    const count = resolution[axis],
      stride = axis === 0 ? cols : 1;
    const [lo, t] = integer_interpolate(0, count - 1, a),
      [hi, u] = integer_interpolate(0, count - 1, b);
    // The pin assigns the lower slice first. For reversed intervals the
    // upper interpolation can therefore read already-collapsed rows.
    const result = points.map((p): Pair | Vec3 =>
      p.length === 2 ? [p[0], p[1]] : [p[0], p[1], p[2]],
    );
    function collapse(
      start: number,
      end: number,
      anchor: number,
      alpha: number,
    ) {
      for (let base = 0; base < points.length; base += count * stride) {
        for (let k = 0; k < stride; k++) {
          const index = base + k + anchor * stride;
          const left = at(result, index),
            right = at(result, index + stride);
          const x = interpolate(left[0], right[0], alpha),
            y = interpolate(left[1], right[1], alpha);
          for (let i = start; i < end; i++)
            result[base + k + i * stride] =
              left.length === 3 && right.length === 3
                ? [x, y, interpolate(left[2], right[2], alpha)]
                : [x, y];
        }
      }
    }
    collapse(0, lo, lo, t);
    collapse(hi + 1, count, hi, u);
    return result;
  }
  pointwise_become_partial(
    source: Surface,
    a: number,
    b: number,
    axis = this.preferred_creation_axis,
  ) {
    if (a <= 0 && b >= 1) return this.match_points(source);
    if (source.points.length !== this.points.length)
      throw new RangeError("Invalid surface partial");
    return this.set_points(
      this.get_partial_points_array(
        source.points,
        a,
        b,
        [...source.shape, 3],
        axis,
      ),
    );
  }
}

export class ParametricSurface extends Surface {
  constructor(
    readonly passed_uv_func: UVFunction,
    options: SurfaceOptions = {},
  ) {
    super(options, passed_uv_func);
  }
}
export class Sphere extends Surface {
  readonly radius: number;
  readonly clockwise: boolean;
  constructor({
    radius = 1,
    clockwise = false,
    ...options
  }: SurfaceOptions & { radius?: number; clockwise?: boolean } = {}) {
    super(
      {
        u_range: [0, TAU],
        v_range: [0, PI],
        resolution: [101, 51],
        ...options,
      },
      (u, v) =>
        mul(
          [
            Math.cos(u) * Math.sin(v),
            (clockwise ? -1 : 1) * Math.sin(u) * Math.sin(v),
            -Math.cos(v),
          ],
          radius,
        ),
    );
    this.radius = radius;
    this.clockwise = clockwise;
  }
}
export class Torus extends Surface {
  readonly r1: number;
  readonly r2: number;
  constructor({
    r1 = 3,
    r2 = 1,
    ...options
  }: SurfaceOptions & { r1?: number; r2?: number } = {}) {
    super({ u_range: [0, TAU], v_range: [0, TAU], ...options }, (u, v) => [
      (r1 - r2 * Math.cos(v)) * Math.cos(u),
      (r1 - r2 * Math.cos(v)) * Math.sin(u),
      -r2 * Math.sin(v),
    ]);
    this.r1 = r1;
    this.r2 = r2;
  }
}
export class Square3D extends Surface {
  constructor({
    side_length = 2,
    ...options
  }: SurfaceOptions & { side_length?: number } = {}) {
    super({
      u_range: [-1, 1],
      v_range: [-1, 1],
      resolution: [2, 2],
      ...options,
    });
    this.scale(side_length / 2);
  }
}
export class Disk3D extends Surface {
  constructor({
    radius = 1,
    ...options
  }: SurfaceOptions & { radius?: number } = {}) {
    super({ v_range: [0, TAU], resolution: [2, 100], ...options }, (u, v) => [
      u * Math.cos(v),
      u * Math.sin(v),
      0,
    ]);
    this.scale(radius);
  }
}
export interface CylinderOptions extends SurfaceOptions {
  radius?: number;
  height?: number;
  axis?: Vec3;
}
export class Cylinder extends Surface {
  readonly radius: number;
  readonly height: number;
  readonly axis: Vec3;
  constructor({
    radius = 1,
    height = 2,
    axis = OUT,
    ...options
  }: CylinderOptions = {}) {
    super({
      u_range: [0, TAU],
      v_range: [-1, 1],
      resolution: [101, 11],
      ...options,
    });
    this.radius = radius;
    this.height = height;
    this.axis = Object.freeze([...axis] as const);
    this.scale(radius);
    const depth = this.get_depth(),
      center = this.get_center()[2],
      matrix = z_to_vector(axis);
    if (depth !== 0)
      this.apply_function(([x, y, z]) => [
        x,
        y,
        center + ((z - center) * height) / depth,
      ]);
    this.apply_function((p) => matvec(matrix, p));
  }
  override uv_func(u: number, v: number): Vec3 {
    return [Math.cos(u), Math.sin(u), v];
  }
}
export class Cone extends Cylinder {
  constructor(options: CylinderOptions = {}) {
    super({ v_range: [0, 1], ...options });
  }
  override uv_func(u: number, v: number): Vec3 {
    return [(1 - v) * Math.cos(u), (1 - v) * Math.sin(u), v];
  }
}
