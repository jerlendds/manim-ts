// manimlib/animation/specialized.py (MIT)
import { Circle } from "../mobject/geometry.js";
import { BLACK, WHITE } from "../constants.js";
import type { Vec3 } from "../utils/math.js";
import { LaggedStart, type AnimationGroupOptions } from "./composition.js";
import { Restore } from "./transform.js";

interface BroadcastOptions extends AnimationGroupOptions {
  small_radius?: number;
  big_radius?: number;
  n_circles?: number;
  start_stroke_width?: number;
  color?: string;
}
export class Broadcast extends LaggedStart {
  readonly small_radius: number;
  readonly big_radius: number;
  readonly n_circles: number;
  readonly start_stroke_width: number;
  readonly color: string;
  constructor(
    readonly focal_point: Vec3,
    {
      small_radius = 0,
      big_radius = 5,
      n_circles = 5,
      start_stroke_width = 8,
      color = WHITE,
      run_time = 3,
      lag_ratio = 0.2,
      remover = true,
      ...options
    }: BroadcastOptions = {},
  ) {
    if (!Number.isSafeInteger(n_circles) || n_circles < 0 || n_circles > 16384)
      throw new RangeError("Invalid broadcast circle count");
    const animations = Array.from({ length: n_circles }, () => {
      const ring = new Circle({
        radius: big_radius,
        stroke_color: BLACK,
        stroke_width: 0,
      });
      ring.add_updater((c) => c.move_to(focal_point));
      ring
        .save_state()
        .set_width(2 * small_radius)
        .set_stroke(color, start_stroke_width);
      return new Restore(ring);
    });
    super(animations, { ...options, run_time, lag_ratio, remover });
    this.small_radius = small_radius;
    this.big_radius = big_radius;
    this.n_circles = n_circles;
    this.start_stroke_width = start_stroke_width;
    this.color = color;
  }
}
