// manimlib/mobject/three_dimensions.py
import { Square, Polygon } from "./geometry.js";
import { BLUE_D, BLUE_E } from "../constants.js";
import { IN } from "../utils/math.js";
import type { VectorStyle } from "./types/vector.js";
import { Group, Mobject } from "./mobject.js";
import {
  Cylinder,
  Square3D,
  Surface,
  type SurfaceOptions,
} from "./types/surface.js";
import { VGroup, VMobject } from "./types/vector.js";
import { BLUE, GREY_A } from "../constants.js";
import {
  add,
  sub,
  mul,
  midpoint,
  get_norm,
  ORIGIN,
  OUT,
  RIGHT,
  LEFT,
  UP,
  DOWN,
  PI,
  type Vec3,
} from "../utils/math.js";
type Pair = readonly [number, number];
function checkExtras(extra: object) {
  const keys = Object.keys(extra);
  if (keys.length)
    throw new TypeError("Unsupported solid options: " + keys.join(", "));
}
export class SurfaceMesh extends VGroup {
  protected static override readonly initialization = "manual" as const;
  readonly resolution: Pair;
  readonly normal_nudge: number;
  constructor(
    readonly uv_surface: Surface,
    {
      resolution = [21, 11],
      stroke_width = 1,
      stroke_color = GREY_A,
      normal_nudge = 0.01,
      depth_test = true,
      ...extra
    }: {
      resolution?: Pair;
      stroke_width?: number;
      stroke_color?: string;
      normal_nudge?: number;
      depth_test?: boolean;
    } = {},
  ) {
    super();
    checkExtras(extra);
    const [nu, nv] = uv_surface.get_resolution();
    if (
      resolution.length !== 2 ||
      !resolution.every((n) => Number.isSafeInteger(n) && n > 0) ||
      resolution[0] * nv + resolution[1] * nu > 1_000_000 ||
      !Number.isFinite(normal_nudge)
    )
      throw new RangeError(
        "Invalid mesh parameters or over 1M sampled anchors",
      );
    this.resolution = Object.freeze([...resolution] as const);
    this.normal_nudge = normal_nudge;
    this.initialize_mobject();
    this.set_stroke(stroke_color, stroke_width);
    // VGroup construction propagates depth without the later apply_depth_test AA change.
    for (const part of this.get_family()) part.depth_test = depth_test;
  }
  override init_points() {
    const [nu, nv] = this.uv_surface.get_resolution();
    const points = this.uv_surface.get_points();
    const nudged = this.uv_surface.get_unit_normals().map((n, i) => {
      const p = points[i];
      if (!p) throw new RangeError("Missing mesh point");
      return add(p, mul(n, this.normal_nudge));
    });
    const sample = (
      size: number,
      count: number,
      stride: number,
      length: number,
      step: number,
    ) => {
      for (let i = 0; i < count; i++) {
        const index = count === 1 ? 0 : (i * (size - 1)) / (count - 1),
          f = index % 1;
        const anchors = Array.from({ length }, (_, j) => {
          const a = nudged[Math.floor(index) * stride + j * step],
            b = nudged[Math.ceil(index) * stride + j * step];
          if (!a || !b) throw new RangeError("Invalid mesh indices");
          return add(mul(a, 1 - f), mul(b, f));
        });
        this.add(new VMobject().set_points_smoothly(anchors));
      }
    };
    sample(nu, this.resolution[0], nv, nv, 1);
    sample(nv, this.resolution[1], 1, nu, nv);
  }
}
export class Line3D extends Cylinder {
  constructor(
    start: Vec3,
    end: Vec3,
    { width = 0.05, ...options }: SurfaceOptions & { width?: number } = {},
  ) {
    const axis = sub(end, start);
    super({
      resolution: [21, 25],
      ...options,
      radius: width / 2,
      axis,
      height: get_norm(axis),
    });
    this.shift(midpoint(start, end));
  }
}
export function square_to_cube_faces<T extends Mobject>(square: T): T[] {
  square.move_to(mul(OUT, square.get_height() / 2));
  return [
    square.copy(),
    ...[RIGHT, UP, LEFT, DOWN].map((axis) =>
      square.copy().rotate(PI / 2, axis, ORIGIN),
    ),
    square.copy().rotate(PI, RIGHT, ORIGIN),
  ];
}
interface CubeOptions {
  color?: string;
  opacity?: number;
  shading?: Vec3;
  square_resolution?: Pair;
  side_length?: number;
}
export class Cube extends Group {
  constructor({
    color = BLUE,
    opacity = 1,
    shading = [0.1, 0.5, 0.1],
    square_resolution = [2, 2],
    side_length = 2,
    ...extra
  }: CubeOptions = {}) {
    checkExtras(extra);
    super(
      ...square_to_cube_faces(
        new Square3D({
          resolution: square_resolution,
          side_length,
          color,
          opacity,
          shading,
        }),
      ),
    );
  }
}
export class Prism extends Cube {
  constructor({
    width = 3,
    height = 2,
    depth = 1,
    ...options
  }: CubeOptions & { width?: number; height?: number; depth?: number } = {}) {
    super(options);
    if (![width, height, depth].every(Number.isFinite))
      throw new RangeError("Invalid prism dimensions");
    const sx = width / this.get_width(),
      sy = height / this.get_height(),
      sz = depth / this.get_depth();
    this.apply_function(([x, y, z]) => [x * sx, y * sy, z * sz]);
  }
}

interface Group3DOptions {
  depth_test?: boolean;
  shading?: Vec3;
}
export class VGroup3D extends VGroup {
  constructor(
    members: readonly VMobject[],
    {
      depth_test = true,
      shading = [0.2, 0.2, 0.2],
      ...extras
    }: Group3DOptions = {},
  ) {
    super(...members);
    checkExtras(extras);
    this.set_shading(...shading);
    if (depth_test) this.apply_depth_test();
  }
}
type VCubeOptions = VectorStyle & Group3DOptions & { side_length?: number };
export class VCube extends VGroup3D {
  constructor({ shading, depth_test, ...options }: VCubeOptions = {}) {
    const face = new Square({
      side_length: 2,
      fill_color: BLUE_D,
      fill_opacity: 1,
      stroke_width: 0,
      ...options,
    });
    super(square_to_cube_faces(face), { shading, depth_test });
    this.match_style(face, false);
    this.set_shading(...(shading ?? [0.2, 0.2, 0.2]), false);
  }
}
export class VPrism extends VCube {
  constructor({
    width = 3,
    height = 2,
    depth = 1,
    ...style
  }: VCubeOptions & { width?: number; height?: number; depth?: number } = {}) {
    super(style);
    this.set_shape(width, height, depth);
  }
}
export class Dodecahedron extends VGroup3D {
  constructor({
    shading,
    depth_test,
    ...style
  }: VectorStyle & Group3DOptions = {}) {
    const phi = (1 + Math.sqrt(5)) / 2;
    const face = new Polygon(
      [
        [phi, 1 / phi, 0],
        [1, 1, 1],
        [1 / phi, 0, phi],
        [1, -1, 1],
        [phi, -1 / phi, 0],
      ],
      {
        fill_color: BLUE_E,
        fill_opacity: 1,
        stroke_color: BLUE_E,
        stroke_width: 1,
        ...style,
      },
    );
    const pair = [face, face.copy().stretch(-1, 2, ORIGIN).reverse_points()];
    const half = [
      ...pair,
      ...pair.map((f) => f.copy().apply_function(([x, y, z]) => [z, x, y])),
      ...pair.map((f) => f.copy().apply_function(([x, y, z]) => [-y, -z, x])),
    ];
    super(
      [
        ...half,
        ...half.map((f) =>
          f
            .copy()
            .apply_function((p) => mul(p, -1))
            .reverse_points(),
        ),
      ],
      { shading, depth_test },
    );
  }
}
export class Prismify extends VGroup3D {
  constructor(
    source: VMobject,
    depth = 1,
    direction: Vec3 = IN,
    options: Group3DOptions = {},
  ) {
    const delta = mul(direction, depth),
      points = source.get_anchors();
    const walls = points.map((a, i) => {
      const b = points[(i + 1) % points.length];
      if (!b) throw new RangeError("Missing wall endpoint");
      return new VMobject()
        .match_style(source)
        .set_points_as_corners([a, b, add(b, delta), add(a, delta)]);
    });
    super(
      [source.copy(), ...walls, source.copy().shift(delta).reverse_points()],
      options,
    );
  }
}
