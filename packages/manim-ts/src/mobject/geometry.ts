// Mathematical primitives from manimlib/mobject/geometry.py (3Blue1Brown, MIT).
import {
  DashedVMobject,
  VMobject,
  VGroup,
  type VectorStyle,
} from "./types/vector.js";
import { Mobject } from "./mobject.js";
import {
  DEFAULT_LIGHT_COLOR,
  DEFAULT_MOBJECT_COLOR,
  BLACK,
  RED,
  SMALL_BUFF,
  MED_SMALL_BUFF,
} from "../constants.js";
import {
  type Vec3,
  add,
  sub,
  mul,
  normalize,
  get_norm,
  dot,
  angle_of_vector,
  angle_between_vectors,
  cross2d,
  rotate_vector,
  rotation_between_vectors,
  quadratic_bezier_points_for_arc,
  find_intersection,
  TAU,
  ORIGIN,
  LEFT,
  RIGHT,
  OUT,
  UP,
  UR,
  DOWN,
} from "../utils/math.js";

function turn(angle: number) {
  return angle - Math.floor(angle / TAU) * TAU;
}
function control(m: VMobject, index: number): Vec3 {
  const p = m.get_points().at(index);
  if (!p) throw new RangeError("Missing curve control");
  return p;
}
function fitBounds(m: VMobject, width: number, height: number) {
  const [cx, cy] = m.get_center();
  const sx = m.get_width() === 0 ? 1 : width / m.get_width(),
    sy = m.get_height() === 0 ? 1 : height / m.get_height();
  if (!Number.isFinite(sx) || !Number.isFinite(sy))
    throw new RangeError("Cannot resize singular bounds");
  m.apply_function(([x, y, z]) => [cx + (x - cx) * sx, cy + (y - cy) * sy, z]);
}
export class TipableVMobject extends VMobject {
  tip?: ArrowTip;
  start_tip?: ArrowTip;
  tip_config: ArrowTipOptions = {
    fill_opacity: 1,
    stroke_width: 0,
    tip_style: 0,
  };
  tip_length?: number;
  add_tip(at_start = false, options: ArrowTipOptions = {}) {
    const tip = this.create_tip(at_start, options);
    this.reset_endpoints_based_on_tip(tip, at_start);
    this.asign_tip_attr(tip, at_start);
    this.add(tip.set_color(this.get_stroke_color()));
    return this;
  }
  create_tip(at_start = false, options: ArrowTipOptions = {}) {
    return this.position_tip(this.get_unpositioned_tip(options), at_start);
  }
  get_unpositioned_tip(options: ArrowTipOptions = {}) {
    return new ArrowTip({ ...this.tip_config, ...options });
  }
  position_tip(tip: ArrowTip, at_start = false) {
    const anchor = at_start ? this.get_start() : this.get_end(),
      handle = at_start ? this.get_first_handle() : this.get_last_handle();
    tip.rotate(
      angle_of_vector(sub(handle, anchor)) - Math.PI - tip.get_angle(),
    );
    return tip.shift(sub(anchor, tip.get_tip_point()));
  }
  reset_endpoints_based_on_tip(tip: ArrowTip, at_start: boolean) {
    if (this.get_length() === 0) return this;
    return this.put_start_and_end_on(
      at_start ? tip.get_base() : this.get_start(),
      at_start ? this.get_end() : tip.get_base(),
    );
  }
  asign_tip_attr(tip: ArrowTip, at_start: boolean) {
    if (at_start) this.start_tip = tip;
    else this.tip = tip;
    return this;
  }
  has_tip() {
    return !!this.tip && this.submobjects.includes(this.tip);
  }
  has_start_tip() {
    return !!this.start_tip && this.submobjects.includes(this.start_tip);
  }
  pop_tips() {
    const [start, end] = this.get_start_and_end();
    const result = new VGroup();
    if (this.tip && this.has_tip()) result.add(this.tip);
    if (this.start_tip && this.has_start_tip()) result.add(this.start_tip);
    this.remove(...result.submobjects);
    this.put_start_and_end_on(start, end);
    return result;
  }
  get_tips() {
    const tips = new VGroup();
    if (this.tip) tips.add(this.tip);
    if (this.start_tip) tips.add(this.start_tip);
    return tips;
  }
  get_tip() {
    const tip = this.tip ?? this.start_tip;
    if (!tip) throw new Error("tip not found");
    return tip;
  }
  get_default_tip_length() {
    if (this.tip_length === undefined)
      throw new Error("tip_length is not defined");
    return this.tip_length;
  }
  override get_start(): Vec3 {
    return this.start_tip && this.has_start_tip()
      ? this.start_tip.get_start()
      : super.get_start();
  }
  override get_end(): Vec3 {
    return this.tip && this.has_tip() ? this.tip.get_start() : super.get_end();
  }

  get_first_handle() {
    return control(this, 1);
  }
  get_last_handle() {
    return control(this, -2);
  }
  get_length() {
    const [a, b] = this.get_start_and_end();
    return get_norm(sub(b, a));
  }
}
export interface ArcOptions extends VectorStyle {
  start_angle?: number;
  angle?: number;
  radius?: number;
  n_components?: number;
  arc_center?: Vec3;
}
export class Arc extends TipableVMobject {
  constructor({
    start_angle = 0,
    angle = TAU / 4,
    radius = 1,
    n_components = Math.trunc(15 * (Math.abs(angle) / TAU)) + 1,
    arc_center = ORIGIN,
    ...style
  }: ArcOptions = {}) {
    super(style);
    this.set_points(quadratic_bezier_points_for_arc(angle, n_components));
    this.rotate(start_angle, OUT, ORIGIN)
      .scale(radius, ORIGIN)
      .shift(arc_center);
  }
  get_arc_center() {
    const a = control(this, 0),
      h = control(this, 1),
      b = control(this, 2);
    return find_intersection(
      a,
      rotate_vector(sub(h, a), TAU / 4),
      b,
      rotate_vector(sub(h, b), TAU / 4),
    );
  }
  get_start_angle() {
    return turn(angle_of_vector(sub(this.get_start(), this.get_arc_center())));
  }
  get_stop_angle() {
    return turn(angle_of_vector(sub(this.get_end(), this.get_arc_center())));
  }
  move_arc_center_to(p: Vec3) {
    return this.shift(sub(p, this.get_arc_center()));
  }
}
export class ArcBetweenPoints extends Arc {
  constructor(start: Vec3, end: Vec3, options: ArcOptions = {}) {
    super(options);
    if (options.angle === 0) this.set_points_as_corners([LEFT, RIGHT]);
    this.put_start_and_end_on(start, end);
  }
}
export class CurvedArrow extends ArcBetweenPoints {
  constructor(start_point: Vec3, end_point: Vec3, options: ArcOptions = {}) {
    super(start_point, end_point, options);
    this.add_tip();
  }
}
export class CurvedDoubleArrow extends CurvedArrow {
  constructor(start_point: Vec3, end_point: Vec3, options: ArcOptions = {}) {
    super(start_point, end_point, options);
    this.add_tip(true);
  }
}
type CircleOptions = Omit<ArcOptions, "angle">;
export class Circle extends Arc {
  constructor(options: CircleOptions = {}) {
    if ("angle" in options) throw new TypeError("Circle has a fixed angle");
    super({ stroke_color: RED, ...options, angle: TAU });
  }
  surround(
    m: Mobject,
    dim_to_match: 0 | 1 | 2 = 0,
    stretch = false,
    buff = MED_SMALL_BUFF,
  ) {
    if (!m.has_points() && !m.submobjects.length) this.scale(0);
    else {
      if (stretch) fitBounds(this, m.get_width(), m.get_height());
      else {
        const size = (obj: Mobject) =>
          dim_to_match === 0
            ? obj.get_width()
            : dim_to_match === 1
              ? obj.get_height()
              : obj.get_depth();
        const before = size(this);
        if (before !== 0) this.scale(size(m) / before);
      }
      this.move_to(m);
    }
    fitBounds(this, this.get_width() + 2 * buff, this.get_height() + 2 * buff);
    return this;
  }
  point_at_angle(angle: number) {
    return this.point_from_proportion(
      turn(angle - this.get_start_angle()) / TAU,
    );
  }
  get_radius() {
    return get_norm(sub(this.get_start(), this.get_center()));
  }
}
type DotOptions = Omit<CircleOptions, "arc_center">;
export class Dot extends Circle {
  constructor(point: Vec3 = ORIGIN, options: DotOptions = {}) {
    if ("arc_center" in options)
      throw new TypeError("Specify Dot center using point");
    super({
      radius: 0.08,
      stroke_color: BLACK,
      stroke_width: 0,
      fill_opacity: 1,
      fill_color: DEFAULT_MOBJECT_COLOR,
      ...options,
      arc_center: point,
    });
  }
}
export class SmallDot extends Dot {
  constructor(point: Vec3 = ORIGIN, options: DotOptions = {}) {
    super(point, { radius: 0.04, ...options });
  }
}
interface Dimensions {
  width?: number;
  height?: number;
}
export class Ellipse extends Circle {
  constructor({
    width = 2,
    height = 1,
    ...options
  }: CircleOptions & Dimensions = {}) {
    super(options);
    fitBounds(this, width, height);
  }
}

interface RingOptions extends VectorStyle {
  inner_radius?: number;
  outer_radius?: number;
}
const solidDefaults = {
  fill_opacity: 1,
  stroke_width: 0,
  fill_color: DEFAULT_LIGHT_COLOR,
};
export class Annulus extends VMobject {
  readonly radius: number;
  constructor({
    inner_radius = 1,
    outer_radius = 2,
    center = ORIGIN,
    ...style
  }: RingOptions & { center?: Vec3 } = {}) {
    super({ ...solidDefaults, ...style });
    this.radius = outer_radius;
    // The ring uses the utility's eight segments, not Circle's sixteen.
    this.add_subpath(
      quadratic_bezier_points_for_arc(TAU).map((p) => mul(p, outer_radius)),
    );
    this.add_subpath(
      quadratic_bezier_points_for_arc(-TAU).map((p) => mul(p, inner_radius)),
    );
    this.shift(center);
  }
}
type AnnularSectorOptions = RingOptions &
  Pick<ArcOptions, "start_angle" | "angle" | "arc_center">;
export class AnnularSector extends VMobject {
  constructor({
    angle = TAU / 4,
    start_angle = 0,
    arc_center = ORIGIN,
    inner_radius = 1,
    outer_radius = 2,
    ...style
  }: AnnularSectorOptions = {}) {
    super({ ...solidDefaults, ...style });
    const arc = (radius: number) =>
      new Arc({ angle, start_angle, arc_center, radius });
    const inner = arc(inner_radius),
      outer = arc(outer_radius);
    this.set_points([...inner.get_points()].reverse());
    this.add_line_to(outer.get_start());
    this.add_subpath(outer.get_points());
    this.add_line_to(inner.get_end());
  }
}
export class Sector extends AnnularSector {
  constructor({
    radius = 1,
    ...options
  }: Omit<AnnularSectorOptions, "inner_radius" | "outer_radius"> & {
    radius?: number;
  } = {}) {
    if ("inner_radius" in options || "outer_radius" in options)
      throw new TypeError("Specify Sector radius using radius");
    super({ ...options, inner_radius: 0, outer_radius: radius });
  }
}
export class CubicBezier extends VMobject {
  constructor(a0: Vec3, h0: Vec3, h1: Vec3, a1: Vec3, style: VectorStyle = {}) {
    super(style);
    this.set_points([a0]);
    this.add_cubic_bezier_curve_to(h0, h1, a1);
  }
}
export class Polyline extends VMobject {
  constructor(vertices: readonly Vec3[], style: VectorStyle = {}) {
    super(style);
    this.set_points_as_corners(vertices);
  }
}

export class Polygon extends VMobject {
  constructor(vertices: readonly Vec3[], options: VectorStyle = {}) {
    super(options);
    const first = vertices[0];
    if (!first) throw new RangeError("Polygon requires at least one vertex");
    this.set_points_as_corners([...vertices, first]);
  }
  round_corners(radius?: number) {
    const vertices = this.get_vertices();
    const n = vertices.length;
    if (n < 3) throw new RangeError("Rounding requires three vertices");
    if (radius === undefined) {
      // The pin excludes the closing edge when selecting a default radius.
      let shortest = Infinity;
      for (let i = 1; i < n; i++) {
        const a = vertices[i - 1],
          b = vertices[i];
        if (!a || !b) throw new RangeError("Missing vertex");
        const delta = sub(a, b);
        if (
          delta.some((v, j) => Math.abs(v) > 1e-8 + 1e-5 * Math.abs(b[j] ?? 0))
        )
          shortest = Math.min(shortest, get_norm(delta));
      }
      radius = shortest / 4;
    }
    if (!Number.isFinite(radius)) throw new RangeError("Invalid corner radius");
    const r = radius;
    const arcs = vertices.map((p, i) => {
      const prev = vertices[(i + n - 1) % n],
        next = vertices[(i + 1) % n];
      if (!prev || !next) throw new RangeError("Missing adjacent vertex");
      const a = normalize(sub(p, prev)),
        b = normalize(sub(next, p));
      const angle = angle_between_vectors(a, b);
      const cut = r * Math.tan(angle / 2);
      return new ArcBetweenPoints(sub(p, mul(a, cut)), add(p, mul(b, cut)), {
        angle: Math.sign(r * cross2d(a, b)) * angle,
        n_components: 2,
      });
    });
    this.clear_points();
    arcs.forEach((arc, i) => {
      const next = arcs[(i + 1) % n];
      if (!next) throw new RangeError("Missing next arc");
      this.add_subpath(arc.get_points()).add_line_to(next.get_start());
    });
    return this;
  }
  get_vertices() {
    return this.get_points()
      .slice(0, -1)
      .filter((_, i) => i % 2 === 0);
  }
}
type RegularOptions = VectorStyle & { radius?: number; start_angle?: number };
export class RegularPolygon extends Polygon {
  constructor({
    n = 6,
    radius = 1,
    start_angle = ((n % 2) * TAU) / 4,
    ...style
  }: RegularOptions & { n?: number } = {}) {
    if (!Number.isSafeInteger(n) || n <= 0 || n > 1_000_000)
      throw new RangeError("Polygon requires 1..1000000 sides");
    const start = rotate_vector(mul(RIGHT, radius), start_angle);
    super(
      Array.from({ length: n }, (_, k) => rotate_vector(start, k * (TAU / n))),
      style,
    );
  }
}
export class Triangle extends RegularPolygon {
  constructor(options: RegularOptions = {}) {
    if ("n" in options) throw new TypeError("Triangle has three vertices");
    super({ ...options, n: 3 });
  }
}
export class Rectangle extends Polygon {
  constructor({
    width = 4,
    height = 2,
    ...style
  }: VectorStyle & Dimensions = {}) {
    const x = width / 2,
      y = height / 2;
    super(
      [
        [x, y, 0],
        [-x, y, 0],
        [-x, -y, 0],
        [x, -y, 0],
      ],
      style,
    );
  }
  surround(mobject: Mobject, buff = SMALL_BUFF) {
    fitBounds(
      this,
      mobject.get_width() + 2 * buff,
      mobject.get_height() + 2 * buff,
    );
    return this.move_to(mobject);
  }
}
export class RoundedRectangle extends Rectangle {
  constructor({
    corner_radius = 0.5,
    ...style
  }: VectorStyle & Dimensions & { corner_radius?: number } = {}) {
    super(style);
    this.round_corners(corner_radius);
  }
}
export class Square extends Rectangle {
  constructor({
    side_length = 2,
    ...options
  }: VectorStyle & { side_length?: number } = {}) {
    if ("width" in options || "height" in options)
      throw new TypeError("Specify Square dimensions using side_length");
    super({ ...options, width: side_length, height: side_length });
  }
}

// Arrow must install its dimensions before its overridden endpoint builder runs.
const deferShape = Symbol("deferShape");
export interface LineOptions extends VectorStyle {
  [deferShape]?: true;
  buff?: number;
  path_arc?: number;
}
export class Line extends TipableVMobject {
  path_arc: number;
  buff: number;
  start: Vec3 = ORIGIN;
  end: Vec3 = ORIGIN;
  constructor(
    start: Vec3 | Mobject = LEFT,
    end: Vec3 | Mobject = RIGHT,
    { buff = 0, path_arc = 0, [deferShape]: defer, ...style }: LineOptions = {},
  ) {
    super(style);
    this.path_arc = path_arc;
    this.buff = buff;
    this.set_start_and_end_attrs(start, end);
    if (!defer) this.set_points_by_ends(this.start, this.end, buff, path_arc);
  }
  set_start_and_end_attrs(start: Vec3 | Mobject, end: Vec3 | Mobject) {
    const direction = normalize(sub(this.pointify(end), this.pointify(start)));
    this.start = this.pointify(start, direction);
    this.end = this.pointify(end, mul(direction, -1));
  }
  pointify(value: Vec3 | Mobject, direction?: Vec3): Vec3 {
    if (!(value instanceof Mobject)) return [...value];
    if (!direction) return value.get_center();
    const [, center, high] = value.get_bounding_box();
    const extents = sub(high, center);
    const ratio = (i: 0 | 1 | 2) =>
      extents[i] === 0 ? 0 : Math.abs(direction[i] / extents[i]);
    const divisor = Math.max(ratio(0), ratio(1), ratio(2));
    if (!divisor) throw new RangeError("No bounding box extent along line");
    return add(center, mul(direction, 1 / divisor));
  }
  set_points_by_ends(start: Vec3, end: Vec3, buff = 0, path_arc = 0) {
    this.set_points([start]);
    this.add_arc_to(end, path_arc);
    if (buff > 0) {
      const length = this.get_arc_length();
      const alpha = Math.min(buff / length, 0.5);
      this.pointwise_become_partial(this, alpha, 1 - alpha);
    }
    return this;
  }
  reset_points_around_ends() {
    return this.set_points_by_ends(
      this.get_start(),
      this.get_end(),
      0,
      this.path_arc,
    );
  }
  set_path_arc(path_arc: number) {
    this.path_arc = path_arc;
    return this.reset_points_around_ends();
  }
  override put_start_and_end_on(start: Vec3, end: Vec3) {
    const a = this.get_start(),
      b = this.get_end();
    const close = (i: 0 | 1 | 2) =>
      Math.abs(a[i] - b[i]) <= 1e-8 + 1e-5 * Math.abs(b[i]);
    if (close(0) && close(1) && close(2))
      return this.set_points_by_ends(start, end, 0, this.path_arc);
    return super.put_start_and_end_on(start, end);
  }
  set_perpendicular_to_camera(camera_frame: {
    get_implied_camera_location(): Vec3;
  }) {
    const toCam = sub(
      camera_frame.get_implied_camera_location(),
      this.get_center(),
    );
    const axis = normalize(this.get_vector());
    const target = sub(toCam, mul(axis, dot(toCam, axis)));
    return this.apply_matrix(
      rotation_between_vectors(this.get_unit_normal(), target),
      this.get_start(),
    );
  }
  get_vector() {
    return sub(this.get_end(), this.get_start());
  }
  get_unit_vector() {
    return normalize(this.get_vector());
  }
  get_angle() {
    return angle_of_vector(this.get_vector());
  }
  get_slope() {
    return Math.tan(this.get_angle());
  }
  get_projection(point: Vec3) {
    const u = this.get_unit_vector(),
      start = this.get_start();
    return add(start, mul(u, dot(sub(point, start), u)));
  }
  set_angle(angle: number, about_point: Vec3 = this.get_start()) {
    return this.rotate(angle - this.get_angle(), OUT, about_point);
  }
  set_length(length: number, about_point = this.get_center()) {
    const old = this.get_length();
    if (old === 0) throw new RangeError("Cannot rescale zero-length line");
    return this.scale(length / old, about_point);
  }
  get_arc_length() {
    // The pinned Line implementation applies this correction only for positive arcs.
    return (
      this.get_length() *
      (this.path_arc > 0
        ? this.path_arc / (2 * Math.sin(this.path_arc / 2))
        : 1)
    );
  }
}

export interface ArrowOptions extends LineOptions {
  thickness?: number;
  tip_width_ratio?: number;
  tip_angle?: number;
  max_tip_length_to_length_ratio?: number;
  max_width_to_length_ratio?: number;
}
export class Arrow extends Line {
  // Misspelling retained from geometry.Arrow
  tickness_multiplier = 0.015;
  tip_index = 0;
  thickness: number;
  tip_width_ratio: number;
  tip_angle: number;
  max_tip_length_to_length_ratio: number;
  max_width_to_length_ratio: number;
  constructor(
    start: Vec3 | Mobject = LEFT,
    end: Vec3 | Mobject = LEFT,
    {
      thickness = 3,
      tip_width_ratio = 5,
      tip_angle = Math.PI / 3,
      max_tip_length_to_length_ratio = 0.5,
      max_width_to_length_ratio = 0.1,
      buff = MED_SMALL_BUFF,
      ...style
    }: ArrowOptions = {},
  ) {
    super(start, end, { ...solidDefaults, ...style, buff, [deferShape]: true });
    this.thickness = thickness;
    this.tip_width_ratio = tip_width_ratio;
    this.tip_angle = tip_angle;
    this.max_tip_length_to_length_ratio = max_tip_length_to_length_ratio;
    this.max_width_to_length_ratio = max_width_to_length_ratio;
    this.set_points_by_ends(this.start, this.end, this.buff, this.path_arc);
  }
  get_key_dimensions(length: number): [number, number, number] {
    let width = this.thickness * this.tickness_multiplier;
    const ratio = this.max_width_to_length_ratio / (width / length);
    if (ratio < 1) width *= ratio;
    let tipWidth = this.tip_width_ratio * width;
    let tipLength = tipWidth / (2 * Math.tan(this.tip_angle / 2));
    const tipRatio = this.max_tip_length_to_length_ratio / (tipLength / length);
    if (tipRatio < 1) {
      tipLength *= tipRatio;
      tipWidth *= tipRatio;
    }
    if (![width, tipWidth, tipLength].every(Number.isFinite))
      throw new RangeError("Invalid arrow dimensions");
    return [width, tipWidth, tipLength];
  }
  override set_points_by_ends(
    start: Vec3,
    end: Vec3,
    buff = 0,
    path_arc = 0,
  ): this {
    const direction = sub(end, start);
    const distance = Math.max(get_norm(direction), 1e-8);
    const [width, tipWidth, tipLength] = this.get_key_dimensions(
      distance - buff,
    );
    let radius = 0;
    if (path_arc === 0) {
      const delta = mul(normalize(direction), buff);
      start = add(start, delta);
      end = sub(end, delta);
    } else {
      radius = distance / 2 / Math.sin(path_arc / 2);
      const center = add(
        mul(add(start, end), 0.5),
        mul(rotate_vector(direction, TAU / 4), 0.5 / Math.tan(path_arc / 2)),
      );
      start = add(center, rotate_vector(sub(start, center), buff / radius));
      end = add(center, rotate_vector(sub(end, center), -buff / radius));
      path_arc -= (2 * buff + tipLength) / radius;
    }
    const vector = sub(end, start);
    let top: Vec3[], bottom: Vec3[];
    if (path_arc === 0) {
      const stem = get_norm(vector) - tipLength;
      top = [1, 0.5, 0].map((t) => [stem * t, width / 2, 0]);
      bottom = top
        .slice()
        .reverse()
        .map((p) => add(p, mul(DOWN, width)));
    } else {
      const curve = quadratic_bezier_points_for_arc(path_arc);
      const side = (p: Vec3, r: number) =>
        add(rotate_vector(mul(p, r), TAU / 4 - path_arc), mul(DOWN, radius));
      top = curve.map((p) => side(p, radius + width / 2));
      bottom = curve.reverse().map((p) => side(p, radius - width / 2));
    }
    const first = top[0],
      other = bottom[0];
    if (!first || !other) throw new RangeError("Empty arrow stem");
    // Build on a plain VMobject: during construction the active tail is the last
    // record, not the tip that get_end() exposes to callers.
    const outline = new VMobject({ long_lines: this.long_lines }).set_points(
      top,
    );
    outline
      .add_line_to(mul(UP, tipWidth / 2))
      .add_line_to(mul(LEFT, tipLength));
    this.tip_index = outline.get_num_points() - 1;
    outline.add_line_to(mul(DOWN, tipWidth / 2)).add_line_to(other);
    outline.add_subpath(bottom).add_line_to(first);
    this.set_points(outline.get_points());
    this.rotate(angle_of_vector(vector) - this.get_angle());
    this.rotate(
      TAU / 4 - Math.acos(normalize(vector)[2]),
      rotate_vector(this.get_unit_vector(), -TAU / 4),
    );
    return this.shift(sub(start, this.get_start()));
  }
  override get_start_and_end(): [Vec3, Vec3] {
    return [this.get_start(), this.get_end()];
  }
  override get_start(): Vec3 {
    return mul(add(control(this, 0), control(this, -3)), 0.5);
  }
  override get_end() {
    return control(this, this.tip_index);
  }
  override put_start_and_end_on(start: Vec3, end: Vec3): this {
    return this.set_points_by_ends(start, end, 0, this.path_arc);
  }
  override scale(factor: number, about = this.get_center()) {
    super.scale(factor, about);
    return this.reset_points_around_ends();
  }
  set_thickness(thickness: number) {
    this.thickness = thickness;
    return this.reset_points_around_ends();
  }
}
export class Vector extends Arrow {
  constructor(
    direction: Vec3 | readonly [number, number] = RIGHT,
    options: ArrowOptions = {},
  ) {
    super(ORIGIN, direction.length === 2 ? [...direction, 0] : direction, {
      buff: 0,
      ...options,
    });
  }
}
export interface ArrowTipOptions extends VectorStyle {
  angle?: number;
  width?: number;
  length?: number;
  tip_style?: 0 | 1 | 2;
  radius?: number;
}
export class ArrowTip extends Triangle {
  constructor({
    angle = 0,
    width = 0.35,
    length = 0.35,
    tip_style = 0,
    ...style
  }: ArrowTipOptions = {}) {
    if ("start_angle" in style)
      throw new TypeError("Specify tip angle using angle");
    super({
      fill_opacity: 1,
      fill_color: DEFAULT_MOBJECT_COLOR,
      stroke_width: 0,
      ...style,
      start_angle: 0,
    });
    this.scale(width / this.get_height());
    fitBounds(this, length, this.get_height());
    if (tip_style === 1) {
      fitBounds(this, length, length * 0.9);
      const p = [...this.get_points()];
      p[4] = add(control(this, 4), mul(RIGHT, 0.6 * length));
      this.set_points(p);
    } else if (tip_style === 2) {
      const dot = new Dot();
      this.set_points(dot.scale(length / (2 * dot.get_width())).get_points());
    } else if (tip_style !== 0) throw new RangeError("Unknown tip style");
    this.rotate(angle);
  }
  get_base() {
    return this.point_from_proportion(0.5);
  }
  get_tip_point() {
    return control(this, 0);
  }
  get_vector() {
    return sub(this.get_tip_point(), this.get_base());
  }
  get_angle() {
    return angle_of_vector(this.get_vector());
  }
  get_length() {
    return get_norm(this.get_vector());
  }
}

export const DEFAULT_DASH_LENGTH = 0.05;
export interface DashedLineOptions extends LineOptions {
  dash_length?: number;
  positive_space_ratio?: number;
}
export class DashedLine extends Line {
  constructor(
    start: Vec3 | Mobject = LEFT,
    end: Vec3 | Mobject = RIGHT,
    {
      dash_length = DEFAULT_DASH_LENGTH,
      positive_space_ratio = 0.5,
      ...options
    }: DashedLineOptions = {},
  ) {
    super(start, end, options);
    const num_dashes = this.calculate_num_dashes(
      dash_length,
      positive_space_ratio,
    );
    const dashes = new DashedVMobject(this, {
      num_dashes,
      positive_space_ratio,
    });
    this.clear_points().add(...dashes.submobjects);
    dashes.clear();
  }
  calculate_num_dashes(dash_length: number, positive_space_ratio: number) {
    if (
      !Number.isFinite(dash_length) ||
      !Number.isFinite(positive_space_ratio) ||
      dash_length === 0
    )
      throw new RangeError("Invalid dash spacing");
    if (positive_space_ratio === 0) return 1;
    return Math.ceil(this.get_length() / (dash_length / positive_space_ratio));
  }
  override get_start(): Vec3 {
    const first = this.submobjects[0];
    return first instanceof VMobject ? first.get_start() : super.get_start();
  }
  override get_end(): Vec3 {
    const last = this.submobjects.at(-1);
    return last instanceof VMobject ? last.get_end() : super.get_end();
  }
  override get_start_and_end(): [Vec3, Vec3] {
    return [this.get_start(), this.get_end()];
  }
  get_first_handle() {
    const handle = this.submobjects[0]?.get_points()[1];
    if (!handle) throw new RangeError("No first dash handle");
    return handle;
  }
  get_last_handle() {
    const handle = this.submobjects.at(-1)?.get_points().at(-2);
    if (!handle) throw new RangeError("No last dash handle");
    return handle;
  }
}

export class TangentLine extends Line {
  constructor(
    vmob: VMobject,
    alpha: number,
    {
      length = 2,
      d_alpha = 1e-6,
      ...options
    }: LineOptions & { length?: number; d_alpha?: number } = {},
  ) {
    const clip = (t: number) => Math.max(0, Math.min(1, t));
    super(
      vmob.pfp(clip(alpha - d_alpha)),
      vmob.pfp(clip(alpha + d_alpha)),
      options,
    );
    this.set_length(length);
  }
}
export class Elbow extends VMobject {
  constructor({
    width = 0.2,
    angle = 0,
    ...style
  }: VectorStyle & { width?: number; angle?: number } = {}) {
    super(style);
    this.set_points_as_corners([UP, UR, RIGHT])
      .set_width(width, false, ORIGIN)
      .rotate_about_origin(angle);
  }
}
export interface StrokeArrowOptions extends LineOptions {
  stroke_width?: number;
  tip_width_ratio?: number;
  tip_len_to_width?: number;
  max_tip_length_to_length_ratio?: number;
  max_width_to_length_ratio?: number;
}
export class StrokeArrow extends Line {
  tip_width_ratio: number;
  tip_len_to_width: number;
  max_tip_length_to_length_ratio: number;
  max_width_to_length_ratio: number;
  original_stroke_width: number;
  n_tip_points = 3;
  constructor(
    start: Vec3 | Mobject,
    end: Vec3 | Mobject,
    {
      stroke_color = DEFAULT_LIGHT_COLOR,
      stroke_width = 5,
      buff = 0.25,
      tip_width_ratio = 5,
      tip_len_to_width = 0.0075,
      max_tip_length_to_length_ratio = 0.3,
      max_width_to_length_ratio = 8,
      ...style
    }: StrokeArrowOptions = {},
  ) {
    super(start, end, {
      ...style,
      stroke_color,
      stroke_width,
      buff,
      [deferShape]: true,
    });
    this.tip_width_ratio = tip_width_ratio;
    this.tip_len_to_width = tip_len_to_width;
    this.max_tip_length_to_length_ratio = max_tip_length_to_length_ratio;
    this.max_width_to_length_ratio = max_width_to_length_ratio;
    this.original_stroke_width = stroke_width;
    this.set_points_by_ends(this.start, this.end, buff, this.path_arc);
  }
  override set_points_by_ends(start: Vec3, end: Vec3, buff = 0, path_arc = 0) {
    super.set_points_by_ends(start, end, buff, path_arc);
    return this.insert_tip_anchor().create_tip_with_stroke_width();
  }
  insert_tip_anchor() {
    const prev = this.get_end(),
      arc = this.get_arc_length(),
      tip =
        this.get_stroke_width() * this.tip_width_ratio * this.tip_len_to_width;
    const limit = this.max_tip_length_to_length_ratio;
    const alpha = tip >= limit * arc ? limit : tip / arc;
    this.pointwise_become_partial(this, 0, 1 - alpha);
    this.start_new_path(this.point_from_proportion(1 - 1e-5));
    this.add_line_to(prev);
    this.n_tip_points = 3;
    return this;
  }
  create_tip_with_stroke_width() {
    const n = this.get_num_points();
    if (n < 3) return this;
    const width =
      this.tip_width_ratio *
      Math.min(
        this.original_stroke_width,
        this.max_width_to_length_ratio * this.get_length(),
      );
    const profile = Array.from({ length: n }, (_, i) =>
      i < n - this.n_tip_points
        ? this.get_stroke_width()
        : (width * (n - 1 - i)) / (this.n_tip_points - 1),
    );
    super.set_stroke(
      undefined,
      profile,
      undefined,
      undefined,
      undefined,
      false,
    );
    return this;
  }
  reset_tip() {
    return this.set_points_by_ends(
      this.get_start(),
      this.get_end(),
      0,
      this.path_arc,
    );
  }
  override set_stroke(...args: Parameters<VMobject["set_stroke"]>) {
    super.set_stroke(...args);
    this.original_stroke_width = this.get_stroke_width();
    if (this.has_points()) this.reset_tip();
    return this;
  }
  override scale(factor: number, about?: Vec3) {
    super.scale(factor, about);
    if (factor !== 1) this.reset_tip();
    return this;
  }
}
