// manimlib/mobject/svg/svg_mobject.py:VMobjectFromSVGPath. SVG coordinates;
// document transforms, y inversion and orientation belong to SVGMobject.
import { VMobject, type VectorStyle } from "../types/vector.js";
import {
  DEG,
  TAU,
  ORIGIN,
  quadratic_bezier_points_for_arc,
  type Vec3,
} from "../../utils/math.js";

// Endpoint-to-center parameterization in the ellipse's own basis. Retain
// svgelements' clamped acos: ceil at multiples of 45 degrees affects topology.
import type { SVGHeight } from "./svgheight.js";
function arc(
  path: VMobject | undefined,
  start: Vec3,
  end: Vec3,
  rx: number,
  ry: number,
  rotation: number,
  large: boolean,
  sweep: boolean,
  measure?: SVGHeight,
) {
  if (!rx || !ry || (start[0] === end[0] && start[1] === end[1]))
    throw new RangeError("Degenerate SVG arc");
  const c = Math.cos(rotation * DEG),
    s = Math.sin(rotation * DEG);
  const dx = (start[0] - end[0]) / 2,
    dy = (start[1] - end[1]) / 2;
  const x = c * dx + s * dy,
    y = c * dy - s * dx;
  const scale = Math.sqrt((x * x) / (rx * rx) + (y * y) / (ry * ry));
  rx = Math.abs(rx) * Math.max(1, scale);
  ry = Math.abs(ry) * Math.max(1, scale);
  const a = rx * rx * (y * y),
    b = ry * ry * (x * x);
  const h =
    (large === sweep ? -1 : 1) *
    Math.sqrt(Math.abs((rx * rx * (ry * ry) - a - b) / (a + b)));
  const cx = (h * rx * y) / ry,
    cy = (-h * ry * x) / rx;
  const ux = (x - cx) / rx,
    uy = (y - cy) / ry,
    vx = (-x - cx) / rx,
    vy = (-y - cy) / ry;
  const cosine =
    (ux * vx + uy * vy) / Math.sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy));
  let angle = Math.acos(Math.max(-1, Math.min(1, cosine)));
  if (ux * vy < uy * vx) angle = TAU - angle;
  if (!sweep) angle -= TAU;
  const t = Math.atan2(uy, ux),
    ct = Math.cos(t),
    st = Math.sin(t);
  if (measure)
    measure.ellipse(
      [
        c * cx - s * cy + (start[0] + end[0]) / 2,
        s * cx + c * cy + (start[1] + end[1]) / 2,
        0,
      ],
      rx,
      ry,
      c,
      s,
      t,
      angle,
    );
  if (!path) return;
  const controls = quadratic_bezier_points_for_arc(
    angle,
    Math.ceil((8 * Math.abs(angle)) / TAU),
  );
  path.append_points(
    controls.slice(1).map(([u, v]): Vec3 => {
      const px = cx + rx * (ct * u - st * v),
        py = cy + ry * (st * u + ct * v);
      return [
        c * px - s * py + (start[0] + end[0]) / 2,
        s * px + c * py + (start[1] + end[1]) / 2,
        0,
      ];
    }),
  );
}

export interface SVGArc {
  start: Vec3;
  end: Vec3;
  rx: number;
  ry: number;
  rotation: number;
  large: boolean;
  sweep: boolean;
}
// Retain detached coordinates, never mutable mobjects or document transforms.
const paths = new Map<string, { points: Vec3[]; weight: number }>();
const pathBudget = 8 * 1024 * 1024;
let retained = 0;
export function clearPathCache() {
  paths.clear();
  retained = 0;
}
export class VMobjectFromSVGPath extends VMobject {
  protected static override readonly initialization = "manual" as const;
  constructor(
    readonly path_obj: string,
    style: VectorStyle = {},
  ) {
    super(style);
    this.initialize_mobject();
  }
  override init_points() {
    if (this.constructor !== VMobjectFromSVGPath) return this.handle_commands();
    if (typeof this.path_obj !== "string" || this.path_obj.length > 1048576)
      return this.handle_commands();
    const key = [
      this.long_lines,
      this.use_simple_quadratic_approx,
      this.tolerance_for_point_equality,
      this.path_obj,
    ].join(":");
    const hit = paths.get(key);
    if (hit) {
      paths.delete(key);
      paths.set(key, hit);
      this.set_points(hit.points);
      return;
    }
    this.handle_commands();
    const weight = key.length * 2 + this.get_points().length * 96;
    if (weight > pathBudget) return;
    while (paths.size >= 512 || retained + weight > pathBudget) {
      const oldest = paths.entries().next();
      if (oldest.done) break;
      retained -= oldest.value[1].weight;
      paths.delete(oldest.value[0]);
    }
    paths.set(key, {
      points: this.get_points().map(([x, y, z]): Vec3 => [x, y, z]),
      weight,
    });
    retained += weight;
  }
  handle_commands() {
    scanPath(this.path_obj, this);
  }
  handle_arc({ start, end, rx, ry, rotation, large, sweep }: SVGArc) {
    arc(this, start, end, rx, ry, rotation, large, sweep);
  }
}
export function scanPath(
  d: string,
  path: VMobject | undefined,
  measure?: SVGHeight,
) {
  if (typeof d !== "string") throw new TypeError("Expected SVG path string");
  if (d.length > 1048576)
    throw new RangeError("SVG path exceeds 1 Mi characters");
  path?.clear_points();
  let i = 0,
    count = 0,
    cmd = "",
    previous = "",
    current = ORIGIN,
    origin = ORIGIN,
    storedOrigin: Vec3 = ORIGIN,
    control = ORIGIN;
  const number = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?/y;
  const space = () => {
    while (i < d.length && /[ \t\r\n]/.test(d.charAt(i))) i++;
  };
  const invalid = () => new SyntaxError("Invalid SVG path at offset " + i);
  let separator = false;
  function read(flag = false) {
    space();
    if (separator && d[i] === ",") {
      i++;
      space();
    }
    separator = true;
    if (flag) {
      if (d[i] !== "0" && d[i] !== "1") throw invalid();
      return Number(d[i++]);
    }
    number.lastIndex = i;
    const match = number.exec(d);
    if (!match) throw invalid();
    i = number.lastIndex;
    const value = Number(match[0]);
    if (!Number.isFinite(Math.fround(value)))
      throw new RangeError("Nonfinite SVG number");
    return value;
  }
  while (true) {
    space();
    if (i === d.length) break;
    if (++count > 65536)
      throw new RangeError("SVG path exceeds command or point budget");
    const token = d.charAt(i);
    if (/[a-zA-Z]/.test(token)) {
      cmd = token;
      i++;
      separator = false;
    }
    const op = cmd.toUpperCase(),
      relative = cmd !== op;
    if (!previous && op !== "M") throw invalid();
    const offset = relative ? current : ORIGIN;
    const pair = (): Vec3 => [read() + offset[0], read() + offset[1], 0];
    const reflected = (): Vec3 => [
      2 * current[0] - control[0],
      2 * current[1] - control[1],
      0,
    ];
    const start = current;
    switch (op) {
      case "M":
        origin = current = pair();
        path?.start_new_path(current);
        storedOrigin = path?.get_end() ?? origin;
        cmd = relative ? "l" : "L";
        break;
      case "L":
      case "H":
      case "V":
        current =
          op === "L"
            ? pair()
            : op === "H"
              ? [read() + offset[0], current[1], 0]
              : [current[0], read() + offset[1], 0];
        path?.add_line_to(current, false);
        break;
      case "Q":
      case "T":
        control =
          op === "Q"
            ? pair()
            : previous === "Q" || previous === "T"
              ? reflected()
              : current;
        current = pair();
        measure?.quadratic(start, control, current);
        path?.add_quadratic_bezier_curve_to(control, current, false);
        break;
      case "C":
      case "S": {
        const h =
          op === "C"
            ? pair()
            : previous === "C" || previous === "S"
              ? reflected()
              : current;
        control = pair();
        current = pair();
        measure?.cubic(start, h, control, current);
        path?.add_cubic_bezier_curve_to(h, control, current);
        break;
      }
      case "A": {
        const rx = read(),
          ry = read(),
          angle = read(),
          large = read(true),
          sweep = read(true),
          end = pair();
        if (path instanceof VMobjectFromSVGPath && !measure)
          path.handle_arc({
            start: current,
            end,
            rx,
            ry,
            rotation: angle,
            large: !!large,
            sweep: !!sweep,
          });
        else arc(path, current, end, rx, ry, angle, !!large, !!sweep, measure);
        current = end;
        break;
      }
      case "Z":
        // Python compares the two stored anchors, not a float32 endpoint against a decimal literal.
        // Avoid rescanning the full accumulated geometry on each close.
        path?.add_line_to(storedOrigin, false);
        current = origin;
        cmd = "";
        break;
      default:
        throw invalid();
    }
    if (path && path.get_num_points() > 262144)
      throw new RangeError("SVG path exceeds point budget");
    measure?.point(current);
    previous = op;
  }
  if (!path) return;
  if (path.has_new_path_started()) {
    if (path.get_num_points() === 1)
      throw new RangeError("SVG move without a drawable path");
    path.set_points(path.get_points().slice(0, -2));
  }
  if (path.get_points().some((p) => !p.every(Number.isFinite)))
    throw new RangeError("Nonfinite SVG controls");
}
