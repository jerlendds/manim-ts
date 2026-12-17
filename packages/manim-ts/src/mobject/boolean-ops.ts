// manimlib/mobject/boolean_ops.py. Skia PathOps via PathKit, not raster masks.
import { VMobject, type VectorStyle } from "./types/vector.js";
import { type Vec3, midpoint } from "../utils/math.js";
type Operation = "DIFFERENCE" | "INTERSECT" | "XOR";
interface Path {
  moveTo(x: number, y: number): void;
  quadTo(x1: number, y1: number, x: number, y: number): void;
  close(): void;
  simplify(): Path | null;
  op(other: Path, op: unknown): Path | null;
  toCmds(): number[][];
  delete(): void;
}
interface PathKit {
  NewPath(): Path;
  PathOp: Record<Operation, unknown>;
  MOVE_VERB: number;
  LINE_VERB: number;
  QUAD_VERB: number;
  CUBIC_VERB: number;
  CLOSE_VERB: number;
}
function isKit(value: unknown): value is PathKit {
  if (
    !value ||
    typeof value !== "object" ||
    !("NewPath" in value) ||
    typeof value.NewPath !== "function" ||
    !("PathOp" in value)
  )
    return false;
  const ops = value.PathOp;
  return (
    !!ops &&
    (typeof ops === "function" || typeof ops === "object") &&
    "DIFFERENCE" in ops &&
    "INTERSECT" in ops &&
    "XOR" in ops &&
    "MOVE_VERB" in value &&
    "LINE_VERB" in value &&
    "QUAD_VERB" in value &&
    "CUBIC_VERB" in value &&
    "CLOSE_VERB" in value
  );
}
let moduleInstance: PathKit | undefined;
/** Install the result of PathKitInit once, before synchronous scene construction. */
export function installPathOps(module: unknown) {
  if (!isKit(module))
    throw new TypeError("Expected an initialized Skia PathKit module");
  moduleInstance = module;
}
function at<T>(a: readonly T[], i: number): T {
  const item = a[i];
  if (item === undefined) throw new RangeError("Incomplete path verb");
  return item;
}
function encode(path: Path, m: VMobject, starts: Vec3[]) {
  for (const child of m.family_members_with_points()) {
    if (!(child instanceof VMobject))
      throw new TypeError("Boolean input must be vector geometry");
    for (const points of child.get_subpaths()) {
      const start = at(points, 0);
      starts.push(start);
      path.moveTo(start[0], start[1]);
      for (let i = 1; i < points.length; i += 2) {
        const h = at(points, i),
          end = at(points, i + 1);
        path.quadTo(h[0], h[1], end[0], end[1]);
      }
      if (m.consider_points_equal(start, at(points, points.length - 1)))
        path.close();
    }
  }
}
function decode(
  kit: PathKit,
  commands: readonly number[][],
  long_lines: boolean,
) {
  const contours: Vec3[][] = [];
  let path: VMobject | undefined;
  function flush() {
    if (!path) return;
    if (path.get_num_points() > 1) {
      if (!path.consider_points_equal(path.get_start(), path.get_end()))
        path.add_line_to(path.get_start());
      contours.push([...path.get_points()]);
    }
    path = undefined;
  }
  for (const cmd of commands) {
    const verb = at(cmd, 0);
    const point = (i: number): Vec3 => [at(cmd, i), at(cmd, i + 1), 0];
    if (verb === kit.MOVE_VERB) {
      flush();
      path = new VMobject({ long_lines }).start_new_path(point(1));
    } else if (!path) throw new Error("Skia contour missing move");
    else if (verb === kit.CLOSE_VERB) flush();
    else if (verb === kit.LINE_VERB) path.add_line_to(point(1));
    else if (verb === kit.QUAD_VERB)
      path.add_quadratic_bezier_curve_to(point(1), point(3));
    else if (verb === kit.CUBIC_VERB)
      path.add_cubic_bezier_curve_to(point(1), point(3), point(5));
    else throw new TypeError("Unsupported Skia path verb: " + verb);
  }
  flush();
  return contours;
}
function cross(a: Vec3, b: Vec3) {
  return a[0] * b[1] - a[1] * b[0];
}
// Signed area by integrating x dy - y dx over quadratic segments.
function area(points: readonly Vec3[]) {
  let sum = 0;
  for (let i = 0; i + 2 < points.length; i += 2) {
    const a = at(points, i),
      h = at(points, i + 1),
      b = at(points, i + 2);
    sum += 2 * cross(a, h) + 2 * cross(h, b) + cross(a, b);
  }
  return sum / 6;
}
// Half-open horizontal ray crossings. Split each quadratic at y extrema
// before bisection so tangencies do not change the containment parity.
function contains(points: readonly Vec3[], [x, y]: Vec3) {
  let inside = false;
  for (let i = 0; i + 2 < points.length; i += 2) {
    const a = at(points, i),
      h = at(points, i + 1),
      b = at(points, i + 2);
    const value = (t: number, k: 0 | 1) =>
      (1 - t) ** 2 * a[k] + 2 * t * (1 - t) * h[k] + t * t * b[k];
    const turn = (a[1] - h[1]) / (a[1] - 2 * h[1] + b[1]);
    let start = 0;
    for (const end of turn > 0 && turn < 1 ? [turn, 1] : [1]) {
      const above = value(start, 1) > y;
      if (above !== value(end, 1) > y) {
        let low = start,
          high = end;
        for (let j = 0; j < 48; j++) {
          const t = (low + high) / 2;
          if (value(t, 1) > y === above) low = t;
          else high = t;
        }
        if (value((low + high) / 2, 0) > x) inside = !inside;
      }
      start = end;
    }
  }
  return inside;
}
function restoreContours(contours: Vec3[][], starts: Vec3[], result: VMobject) {
  const areas = contours.map(area);
  const records: Vec3[] = [];
  contours.forEach((points, i) => {
    const signed = at(areas, i);
    let depth = 0;
    for (let j = 0; j < contours.length; j++) {
      if (
        Math.abs(at(areas, j)) > Math.abs(signed) &&
        contains(at(contours, j), at(points, 0))
      )
        depth++;
    }
    if (signed < 0 !== (depth % 2 === 1)) points.reverse();
    // Keep an input start where Skia returned it as a surviving anchor.
    const anchor = points.findIndex(
      (p, k) =>
        k % 2 === 0 && starts.some((s) => s[0] === p[0] && s[1] === p[1]),
    );
    if (anchor > 0)
      points = points.slice(anchor).concat(points.slice(1, anchor + 1));
    if (records.length) records.push(at(records, records.length - 1));
    // A closing straight segment is emitted as CLOSE by the Python pen.
    const n = points.length;
    const center = midpoint(at(points, n - 3), at(points, n - 1));
    for (const p of points) records.push(p);
    if (!result.consider_points_equal(center, at(points, n - 2))) {
      records.push(at(points, n - 1), at(points, n - 1));
    }
  });
  if (records.length) result.set_points(records).reverse_points();
}
function combine(
  target: VMobject,
  inputs: readonly VMobject[],
  operation: Operation | "UNION",
) {
  if (inputs.length < 2)
    throw new RangeError("At least 2 mobjects needed for " + operation);
  const kit = moduleInstance;
  if (!kit)
    throw new Error(
      "Initialize Skia with installPathOps or loadPathOps before constructing Boolean objects",
    );
  const starts: Vec3[] = [];
  const path = kit.NewPath();
  try {
    if (operation === "UNION") {
      for (const m of inputs) encode(path, m, starts);
      if (!path.simplify()) throw new Error("Skia union failed");
    } else {
      encode(path, at(inputs, 0), starts);
      for (const m of inputs.slice(1)) {
        const other = kit.NewPath();
        try {
          encode(other, m, starts);
          if (!path.op(other, kit.PathOp[operation]))
            throw new Error("Skia " + operation + " failed");
        } finally {
          other.delete();
        }
      }
    }
    restoreContours(
      decode(kit, path.toCmds(), target.long_lines),
      starts,
      target,
    );
  } finally {
    path.delete();
  }
}
type Args = VMobject[] | [readonly VMobject[], VectorStyle?];
function variadic(args: Args): args is VMobject[] {
  return !args.length || args[0] instanceof VMobject;
}
abstract class BooleanGroup extends VMobject {
  constructor(operation: Operation | "UNION", args: Args) {
    super(variadic(args) ? {} : args[1]);
    combine(this, variadic(args) ? args : args[0], operation);
  }
}
export class Union extends BooleanGroup {
  constructor(...args: Args) {
    super("UNION", args);
  }
}
export class Intersection extends BooleanGroup {
  constructor(...args: Args) {
    super("INTERSECT", args);
  }
}
export class Exclusion extends BooleanGroup {
  constructor(...args: Args) {
    super("XOR", args);
  }
}
export class Difference extends VMobject {
  constructor(subject: VMobject, clip: VMobject, style: VectorStyle = {}) {
    super(style);
    combine(this, [subject, clip], "DIFFERENCE");
  }
}
