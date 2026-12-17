import { Mobject, rgba, at, rgba32, type RGBA } from "../mobject.js";
import { color_gradient } from "../../utils/color.js";
import { interpolate, type Vec3 } from "../../utils/math.js";

export class PMobject extends Mobject {
  set_color_by_gradient(...colors: string[]) {
    this.colors = color_gradient(colors, this.points.length).map((c) =>
      rgba(c, 1),
    );
    return this;
  }
  match_colors(other: PMobject) {
    const source = other.colors;
    if (!source.length && this.points.length)
      throw new RangeError("Empty source colors");
    this.colors = this.points.map((_, i) => {
      const t = (i * (source.length - 1)) / Math.max(this.points.length - 1, 1);
      const a = at(source, Math.floor(t)),
        b = at(source, Math.ceil(t));
      const f = (j: 0 | 1 | 2 | 3) => interpolate(a[j], b[j], t % 1);
      return rgba32([f(0), f(1), f(2), f(3)]);
    });
    return this;
  }
  protected select_records(records: readonly (readonly [PMobject, number])[]) {
    const points = records.map(([m, i]) => at(m.points, i)),
      colors = records.map(([m, i]) => at(m.colors, i));
    this.set_points(points);
    this.colors = colors;
  }
  private rows() {
    return this.points.map((_, i) => [this, i] as const);
  }
  filter_out(condition: (p: Vec3) => boolean) {
    for (const m of this.family_members_with_points()) {
      if (!(m instanceof PMobject))
        throw new TypeError("Expected PMobject family");
      m.select_records(m.rows().filter(([, i]) => !condition(at(m.points, i))));
    }
    return this;
  }
  sort_points(fn: (p: Vec3) => number = (p) => p[0]) {
    for (const m of this.family_members_with_points()) {
      if (!(m instanceof PMobject))
        throw new TypeError("Expected PMobject family");
      const keys = m.points.map((p) => fn(p));
      m.select_records(
        m.rows().sort(([, a], [, b]) => at(keys, a) - at(keys, b)),
      );
    }
    return this;
  }
  ingest_submobjects() {
    this.select_records(
      this.get_family().flatMap((m) => {
        if (!(m instanceof PMobject))
          throw new TypeError("Expected PMobject family");
        return m.rows();
      }),
    );
    return this;
  }
  point_from_proportion(alpha: number) {
    const p = this.points.at(Math.trunc(alpha * (this.points.length - 1)));
    if (!p || !Number.isFinite(alpha))
      throw new RangeError("Point index out of bounds");
    return p;
  }
  pointwise_become_partial(source: PMobject, a: number, b: number) {
    if (!Number.isFinite(a) || !Number.isFinite(b))
      throw new RangeError("Invalid partial range");
    const n = source.points.length;
    this.select_records(
      source.rows().slice(Math.trunc(a * n), Math.trunc(b * n)),
    );
    return this;
  }
  add_points(
    points: readonly Vec3[],
    colors?: readonly RGBA[],
    color?: string,
    opacity?: number,
  ) {
    if (color !== undefined)
      colors = points.map(() =>
        rgba(color, opacity ?? this.colors.at(-1)?.[3] ?? this.defaultColor[3]),
      );
    if (colors && colors.length !== points.length)
      throw new Error("Expected one RGBA per point");
    const old = this.colors;
    this.set_points([...this.points, ...points]);
    this.colors = old.concat(
      points.map((_, i) =>
        colors ? rgba32(at(colors, i)) : (old.at(-1) ?? this.defaultColor),
      ),
    );
    return this;
  }
  add_point(p: Vec3, record?: RGBA, color?: string, opacity?: number) {
    return this.add_points([p], record ? [record] : undefined, color, opacity);
  }
}
export class PGroup extends PMobject {
  constructor(...members: PMobject[]) {
    super();
    if (!members.every((m) => m instanceof PMobject))
      throw new TypeError("Expected PMobject children");
    this.add(...members);
  }
}
