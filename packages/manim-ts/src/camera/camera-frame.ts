import {
  type Vec3,
  type Quaternion,
  ORIGIN,
  OUT,
  quaternion_mult,
  quaternion_from_angle_axis as axisAngle,
  rotation_matrix_transpose_from_quaternion as rotation,
  UP,
  RIGHT,
  DEG,
  add,
  mul,
  dot,
  transpose,
  matvec,
  sub,
  type PathFunction,
} from "../utils/math.js";
import { AnimationBuilder, Mobject } from "../mobject/mobject.js";
import {
  uniform_block_dtype,
  COMMON_UNIFORMS,
  Uniforms,
} from "../renderer/shader-source.js";
import { positive } from "../utils/validation.js";

export type CameraAxes = "zxz" | "zxy";
export interface CameraFrameOptions {
  frame_shape?: readonly [number, number];
  center_point?: Vec3;
  fovy?: number;
  euler_axes?: CameraAxes;
  z_index?: number;
}
export class CameraAnimationBuilder extends AnimationBuilder {
  private get frame() {
    if (!(this.target instanceof CameraFrame))
      throw new TypeError("Expected camera frame target");
    return this.target;
  }
  set_orientation(rotation: Quaternion) {
    return this.invoke(this.frame.set_orientation, rotation);
  }
  reorient(...args: Parameters<CameraFrame["reorient"]>) {
    return this.invoke(this.frame.reorient, ...args);
  }
  set_euler_angles(...args: Parameters<CameraFrame["set_euler_angles"]>) {
    return this.invoke(this.frame.set_euler_angles, ...args);
  }
  increment_euler_angles(
    ...args: Parameters<CameraFrame["increment_euler_angles"]>
  ) {
    return this.invoke(this.frame.increment_euler_angles, ...args);
  }
  set_theta(v: number) {
    return this.invoke(this.frame.set_theta, v);
  }
  set_phi(v: number) {
    return this.invoke(this.frame.set_phi, v);
  }
  set_gamma(v: number) {
    return this.invoke(this.frame.set_gamma, v);
  }
  increment_theta(v: number, units = 1) {
    return this.invoke(this.frame.increment_theta, v, units);
  }
  increment_phi(v: number, units = 1) {
    return this.invoke(this.frame.increment_phi, v, units);
  }
  increment_gamma(v: number, units = 1) {
    return this.invoke(this.frame.increment_gamma, v, units);
  }
  set_field_of_view(v: number) {
    return this.invoke(this.frame.set_field_of_view, v);
  }
  set_focal_distance(v: number) {
    return this.invoke(this.frame.set_focal_distance, v);
  }
  to_default_state() {
    return this.invoke(this.frame.to_default_state);
  }
}
const standardShape = Object.freeze([128 / 9, 8] as const);
const cameraFrameLayout = uniform_block_dtype(
  ...COMMON_UNIFORMS,
  ["orientation", 4],
  ["fovy", 1],
);
export class CameraFrame extends Mobject {
  protected override get uniform_layout() {
    return cameraFrameLayout;
  }
  override get_uniforms() {
    return super
      .get_uniforms()
      .set("orientation", this.orientation)
      .set("fovy", this.fovy);
  }
  protected override apply_specific_uniforms(block: Uniforms) {
    const component = (i: number) => block.component("orientation", i);
    this.orientation = [component(0), component(1), component(2), component(3)];
    this.fovy = block.component("fovy");
  }
  readonly reference_shape: readonly [number, number];
  private orientation: Quaternion = [0, 0, 0, 1];
  private default_orientation: Quaternion = this.orientation;
  private fovy = Math.PI / 4;
  euler_axes: CameraAxes = "zxz";
  override get animate(): CameraAnimationBuilder {
    return new CameraAnimationBuilder(this);
  }
  constructor(
    {
      frame_shape,
      center_point = ORIGIN,
      fovy = Math.PI / 4,
      euler_axes = "zxz",
      z_index = -1,
      ...rest
    }: CameraFrameOptions = {},
    referenceShape: readonly [number, number] = standardShape,
  ) {
    super({ z_index });
    if (Object.keys(rest).length)
      throw new TypeError("Unsupported camera frame option");
    this.reference_shape = Object.freeze([
      positive(referenceShape[0], "frame width"),
      positive(referenceShape[1], "frame height"),
    ] as const);
    const [w, h] = frame_shape ?? this.reference_shape;
    this.set_points([
      ORIGIN,
      [-w / 2, 0, 0],
      [w / 2, 0, 0],
      [0, -h / 2, 0],
      [0, h / 2, 0],
    ]);
    this.move_to(center_point)
      .set_field_of_view(fovy)
      .set_euler_axes(euler_axes);
  }
  private anchor(index: number) {
    const p = this.get_points()[index];
    if (!p) throw new Error("Missing camera frame anchor");
    return p;
  }
  override get_center(): Vec3 {
    return this.anchor(0);
  }
  override get_width() {
    return this.anchor(2)[0] - this.anchor(1)[0];
  }
  override get_height() {
    return this.anchor(4)[1] - this.anchor(3)[1];
  }
  override get_shape(): readonly [number, number] {
    return [this.get_width(), this.get_height()];
  }
  get_aspect_ratio() {
    return this.get_width() / this.get_height();
  }
  set_orientation([x, y, z, w]: Quaternion) {
    const n = positive(Math.hypot(x, y, z, w), "quaternion norm");
    this.orientation = [
      Math.fround(x / n),
      Math.fround(y / n),
      Math.fround(z / n),
      Math.fround(w / n),
    ];
    return this;
  }
  get_orientation(): Quaternion {
    const [x, y, z, w] = this.orientation,
      n = positive(Math.hypot(x, y, z, w), "quaternion norm");
    return [x / n, y / n, z / n, w / n];
  }
  make_orientation_default() {
    this.default_orientation = this.get_orientation();
    return this;
  }
  override rotate(angle: number, axis: Vec3 = OUT, _about?: Vec3) {
    return this.set_orientation(
      quaternion_mult(axisAngle(angle, axis), this.get_orientation()),
    );
  }
  set_euler_axes(seq: CameraAxes) {
    if (seq !== "zxz" && seq !== "zxy")
      throw new TypeError("Unsupported Euler sequence: " + seq);
    this.euler_axes = seq;
    return this;
  }
  protected override copy_data(m: Mobject) {
    if (!(m instanceof CameraFrame))
      throw new TypeError("CameraFrame required");
    super.copy_data(m);
    this.orientation = m.orientation;
    this.fovy = m.fovy;
  }
  to_default_state() {
    return this.set_shape(...this.reference_shape)
      .center()
      .set_orientation(this.default_orientation);
  }
  get_euler_angles(): Vec3 {
    const [x, y, z, w] = this.get_orientation();
    if (
      Math.abs(x) <= 1e-8 &&
      Math.abs(y) <= 1e-8 &&
      Math.abs(z) <= 1e-8 &&
      Math.abs(w - 1) <= 1.001e-5
    )
      return [0, 0, 0];
    if (this.euler_axes === "zxy") {
      const [a, b, c] = rotation(this.orientation);
      const phi = Math.atan2(-b[2], Math.hypot(b[0], b[1]));
      if (Math.abs(Math.cos(phi)) < 1e-7)
        return [0, phi, Math.atan2(-a[1], a[0])];
      return [Math.atan2(a[2], c[2]), phi, Math.atan2(b[0], b[1])];
    }
    // Rz(theta) Rx(phi) Rz(gamma): z,w encode the half-sum;
    // y,x encode the half-difference. Collapse gamma near either pole.
    const sum = Math.atan2(z, w),
      diff = Math.atan2(y, x);
    const phi = 2 * Math.atan2(Math.hypot(x, y), Math.hypot(z, w));
    const wrap = (v: number) =>
      v > Math.PI ? v - 2 * Math.PI : v < -Math.PI ? v + 2 * Math.PI : v;
    const theta = wrap(sum + diff),
      gamma = wrap(sum - diff);
    if (phi <= 0.01) return [theta + gamma, phi, 0];
    if (Math.PI - phi <= 0.01 + Math.PI * 1e-5) return [theta - gamma, phi, 0];
    return [theta, phi, gamma];
  }
  get_theta() {
    return this.get_euler_angles()[0];
  }
  get_phi() {
    return this.get_euler_angles()[1];
  }
  get_gamma() {
    return this.get_euler_angles()[2];
  }
  set_euler_angles(theta?: number, phi?: number, gamma?: number, units = 1) {
    const [t, p, g] = this.get_euler_angles();
    return this.set_orientation(
      quaternion_mult(
        axisAngle(
          theta === undefined ? t : theta * units,
          this.euler_axes === "zxz" ? OUT : UP,
        ),
        axisAngle(phi === undefined ? p : phi * units, RIGHT),
        axisAngle(gamma === undefined ? g : gamma * units, OUT),
      ),
    );
  }
  reorient(
    theta?: number,
    phi?: number,
    gamma?: number,
    center?: Vec3,
    height?: number,
  ) {
    this.set_euler_angles(theta, phi, gamma, DEG);
    if (center) this.move_to(center);
    if (height !== undefined) this.set_height(height);
    return this;
  }
  increment_euler_angles(dtheta = 0, dphi = 0, dgamma = 0, units = 1) {
    const [theta, phi, gamma] = this.get_euler_angles();
    return this.set_euler_angles(
      theta + dtheta * units,
      this.euler_axes === "zxz"
        ? Math.max(0, Math.min(Math.PI, phi + dphi * units))
        : Math.max(-Math.PI / 2, Math.min(Math.PI / 2, phi + dphi * units)),
      gamma + dgamma * units,
    );
  }
  set_theta(v: number) {
    return this.set_euler_angles(v);
  }
  set_phi(v: number) {
    return this.set_euler_angles(undefined, v);
  }
  set_gamma(v: number) {
    return this.set_euler_angles(undefined, undefined, v);
  }
  increment_theta(v: number, units = 1) {
    return this.increment_euler_angles(v, 0, 0, units);
  }
  increment_phi(v: number, units = 1) {
    return this.increment_euler_angles(0, v, 0, units);
  }
  increment_gamma(v: number, units = 1) {
    return this.increment_euler_angles(0, 0, v, units);
  }
  add_ambient_rotation(speed = DEG) {
    return this.add_updater((m, dt) => {
      if (!(m instanceof CameraFrame))
        throw new TypeError("Expected camera frame");
      m.increment_theta(speed * dt);
    });
  }
  get_scale() {
    return positive(
      this.get_height() / this.reference_shape[1],
      "camera scale",
    );
  }
  set_field_of_view(fovy: number) {
    if (!(fovy > 0 && fovy < Math.PI))
      throw new RangeError("Field of view must be between zero and pi");
    this.fovy = Math.fround(fovy);
    return this;
  }
  get_field_of_view() {
    return this.fovy;
  }
  set_focal_distance(distance: number) {
    return this.set_field_of_view(
      2 *
        Math.atan(
          (0.5 * this.get_height()) / positive(distance, "focal distance"),
        ),
    );
  }
  get_implied_camera_location() {
    return add(
      this.get_center(),
      mul(
        this.get_inverse_camera_rotation_matrix()[2],
        this.get_focal_distance(),
      ),
    );
  }
  get_view_matrix(_refresh = false) {
    const center = this.get_center(),
      scale = this.get_scale();
    return [
      ...this.get_inverse_camera_rotation_matrix().map((row) => [
        ...mul(row, 1 / scale),
        -dot(row, center) / scale,
      ]),
      [0, 0, 0, 1],
    ];
  }
  get_inv_view_matrix() {
    const [x, y, z] = this.get_center(),
      scale = this.get_scale(),
      [a, b, c] = rotation(this.orientation);
    return [
      [...mul(a, scale), x],
      [...mul(b, scale), y],
      [...mul(c, scale), z],
      [0, 0, 0, 1],
    ];
  }
  get_focal_distance() {
    return this.get_height() / 2 / Math.tan(this.fovy / 2);
  }
  get_inverse_camera_rotation_matrix() {
    return transpose(rotation(this.orientation));
  }
  to_fixed_frame_point(p: Vec3, relative = false) {
    return mul(
      matvec(
        this.get_inverse_camera_rotation_matrix(),
        relative ? p : sub(p, this.get_center()),
      ),
      1 / this.get_scale(),
    );
  }
  from_fixed_frame_point(p: Vec3, relative = false) {
    const q = mul(matvec(rotation(this.orientation), p), this.get_scale());
    return relative ? q : add(q, this.get_center());
  }
  override interpolate(
    a: Mobject,
    b: Mobject,
    t: number,
    path_func?: PathFunction,
  ): this {
    if (!(a instanceof CameraFrame && b instanceof CameraFrame))
      throw new TypeError("Camera frame endpoints required");
    super.interpolate(a, b, t, path_func);
    if (!this.skip_uniform_interpolation) {
      const blend = (x: number, y: number) =>
        Math.fround(
          Math.fround(Math.fround(1 - t) * x) + Math.fround(Math.fround(t) * y),
        );
      const q = (i: 0 | 1 | 2 | 3) => blend(a.orientation[i], b.orientation[i]);
      this.orientation = [q(0), q(1), q(2), q(3)];
      this.fovy = blend(a.fovy, b.fovy);
    }
    return this;
  }
}
