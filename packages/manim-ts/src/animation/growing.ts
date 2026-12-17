import { Transform, type TransformOptions } from "./transform.js";
import type { Mobject } from "../mobject/mobject.js";
import type { Vec3 } from "../utils/math.js";
import type { Arrow } from "../mobject/geometry.js";

export class GrowFromPoint extends Transform {
  private readonly pointColor?: string;
  constructor(
    m: Mobject,
    readonly point: Vec3,
    {
      point_color,
      ...options
    }: TransformOptions & { point_color?: string } = {},
  ) {
    super(m, m, options);
    this.pointColor = point_color;
  }
  protected override create_target() {
    return this.mobject.copy();
  }
  protected override create_starting_mobject() {
    const start = this.mobject.copy().scale(0).move_to(this.point);
    if (this.pointColor !== undefined) start.set_color(this.pointColor);
    return start;
  }
}
export class GrowFromCenter extends GrowFromPoint {
  constructor(
    m: Mobject,
    options: TransformOptions & { point_color?: string } = {},
  ) {
    super(m, m.get_center(), options);
  }
}
export class GrowFromEdge extends GrowFromPoint {
  constructor(
    m: Mobject,
    edge: Vec3,
    options: TransformOptions & { point_color?: string } = {},
  ) {
    super(m, m.get_bounding_box_point(edge), options);
  }
}

export class GrowArrow extends GrowFromPoint {
  constructor(
    arrow: Arrow,
    options: TransformOptions & { point_color?: string } = {},
  ) {
    super(arrow, arrow.get_start(), options);
  }
}
