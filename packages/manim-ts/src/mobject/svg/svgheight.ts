// SVG bbox() is measured before converting cubics to quadratic Manim records.
// Project first, since shear/rotation can move the extrema along the curve.
import { bezier, TAU, type Vec3 } from "../../utils/math.js";
import type { Affine } from "./svgtransform.js";
export class SVGHeight {
  private low = Infinity;
  private high = -Infinity;
  matrix: Affine = [1, 0, 0, 1, 0, 0];
  get height() {
    if (this.low > this.high)
      throw new RangeError("SVG has no content to measure");
    return this.high - this.low;
  }
  private y(p: Vec3) {
    return this.matrix[1] * p[0] + this.matrix[3] * p[1] + this.matrix[5];
  }
  private include(y: number) {
    if (!Number.isFinite(y)) throw new RangeError("Nonfinite SVG height");
    this.low = Math.min(this.low, y);
    this.high = Math.max(this.high, y);
  }
  point(p: Vec3) {
    this.include(this.y(p));
  }
  quadratic(start: Vec3, control: Vec3, end: Vec3) {
    const a = this.y(start),
      b = this.y(control),
      c = this.y(end);
    const t = (a - b) / (a - 2 * b + c);
    if (t > 0 && t < 1) this.include(bezier([a, b, c])(t));
  }
  cubic(start: Vec3, h: Vec3, k: Vec3, end: Vec3) {
    const p = this.y(start),
      q = this.y(h),
      r = this.y(k),
      s = this.y(end);
    // Derivative divided by 3; avoid cancellation at the smaller root.
    const a = s - 3 * r + 3 * q - p,
      b = 2 * (p - 2 * q + r),
      c = q - p;
    const sample = bezier([p, q, r, s]);
    const root = (t: number) => {
      if (t > 0 && t < 1) this.include(sample(t));
    };
    if (a === 0) {
      if (b !== 0) root(-c / b);
      return;
    }
    const det = b * b - 4 * a * c;
    if (det < 0) return;
    const f = -0.5 * (b + (b < 0 ? -1 : 1) * Math.sqrt(det));
    root(f / a);
    if (f !== 0) root(c / f);
  }
  ellipse(
    center: Vec3,
    rx: number,
    ry: number,
    c = 1,
    s = 0,
    start = 0,
    sweep = TAU,
  ) {
    const [, b, , d] = this.matrix;
    const a = rx * (b * c + d * s),
      v = ry * (d * c - b * s);
    const top = Math.atan2(v, a),
      offset = Math.hypot(a, v);
    for (const sign of [1, -1]) {
      const t = sign === 1 ? top : top + Math.PI;
      const distance = ((((t - start) * Math.sign(sweep)) % TAU) + TAU) % TAU;
      if (distance <= Math.abs(sweep))
        this.include(this.y(center) + sign * offset);
    }
  }
}
