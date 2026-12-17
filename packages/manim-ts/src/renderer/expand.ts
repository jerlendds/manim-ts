import type { ColorProgram } from "../shaders/inserts/color-program.js";
import { addLight } from "./mesh.js";
// CPU counterpart of the vertex stages of fill.wgsl and stroke.wgsl.
// Each triangle-list vertex: WebGPU clip position, straight color, uv, mode, padding.
import {
  add,
  sub,
  mul,
  cross,
  dot,
  normalize,
  get_norm,
  midpoint,
  ORIGIN,
  project_along_vector,
  type Vec3,
} from "../utils/math.js";
import type { VMobject } from "../mobject/types/vector.js";
import type { DrawCommand } from "../camera/camera.js";
interface View {
  reserveVertices(count: number): void;
  clipPoint(v: Vec3): readonly [number, number, number, number];
  cameraPosition: Vec3;
  scale: number;
  pixelSize: number;
  normal?: Vec3;
  light?: Vec3;
  strokeProgram?: ColorProgram;
  distances?: (point: Vec3) => readonly number[];
  shading?: Vec3;
  flat?: boolean;
}
type Color = readonly [number, number, number, number];
function equal(a: Vec3, b: Vec3) {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}
function smoothstep(low: number, high: number, v: number) {
  const t = Math.max(0, Math.min(1, (v - low) / (high - low)));
  return t * t * (3 - 2 * t);
}
function joint(a: Vec3, b: Vec3, n: Vec3, roundness: number) {
  const sin = dot(cross(a, b), n),
    cos = dot(a, b);
  if (Math.abs(sin) < 1e-6) return 0;
  return (smoothstep(-0.95, -0.5, cos) * (1 - roundness) * (cos - 1)) / sin;
}
function flat(t: Vec3, n: Vec3) {
  return normalize(project_along_vector(t, n));
}
function strip(
  view: View,
  dst: number[],
  color: Color | ((p: Vec3, t: number) => Color),
  startWidth: number,
  aa: number,
  roundness: number,
  start: Vec3,
  h: Vec3,
  end: Vec3,
  previous: Vec3,
  next: Vec3,
  endWidth = startWidth,
) {
  const c1 = mul(sub(h, start), 2),
    c2 = add(sub(start, mul(h, 2)), end);
  const area = 0.5 * get_norm(cross(sub(h, start), sub(end, start)));
  // 31 available segments less 3 reserved pairs of joint triangles.
  const segments = Math.min(
    28,
    1 + Math.round((100 * Math.sqrt(area)) / view.scale),
  );

  function vertex(p: Vec3, dist: number, edge: number, shade: Color) {
    return [
      ...view.clipPoint(p),
      ...shade,
      dist / aa,
      edge / aa,
      2,
      0,
      ...(view.distances?.(p) ?? []),
    ];
  }
  let left: number[] | undefined, right: number[] | undefined;
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    // stroke.wgsl mixes the two anchor widths, ignoring the control's
    // width except for rejection of a completely zero-width segment.
    const width = startWidth + (endWidth - startWidth) * t;
    const half = (width + aa) / 2;
    const p = add(add(start, mul(c1, t)), mul(c2, t * t));
    const tangent = add(c1, mul(c2, 2 * t));
    const n =
      view.flat && view.normal
        ? view.normal
        : normalize(sub(view.cameraPosition, p));
    const dir = flat(tangent, n);
    const unitTan = view.flat ? normalize(tangent) : dir;
    const neighbor = i === 0 ? previous : i === segments ? next : ORIGIN;
    const other = flat(neighbor, n);
    const shift =
      i === 0
        ? -joint(other, dir, n, roundness)
        : joint(dir, other, n, roundness);
    // stroke.wgsl: step_to_corner. Approaching the line of sight, fade
    // out the component perpendicular to the object's original tangent plane.
    let across = normalize(cross(n, unitTan));
    const alignment = Math.abs(dot(normalize(tangent), n));
    if (alignment > 0.99 && view.normal) {
      const perp = normalize(cross(view.normal, tangent));
      across = sub(
        across,
        mul(perp, smoothstep(0.99, 1, alignment) * dot(across, perp)),
      );
    }
    const step = add(across, mul(unitTan, shift));
    const baseColor = typeof color === "function" ? color(p, t) : color;
    const own = view.strokeProgram?.(baseColor, p, n) ?? baseColor;
    const shade =
      view.light && view.shading
        ? addLight(own, p, n, view.shading, view.cameraPosition, view.light)
        : own;
    const a = vertex(sub(p, mul(step, half)), -half, width / 2, shade);
    const b = vertex(add(p, mul(step, half)), half, width / 2, shade);
    if (left && right) {
      view.reserveVertices(6);
      dst.push(...left, ...right, ...a, ...a, ...right, ...b);
    }
    left = a;
    right = b;
    if (i !== segments || equal(other, ORIGIN) || equal(dir, ORIGIN)) continue;
    const outward = dot(cross(dir, other), n) < 0 ? 1 : -1;
    const edgeIn = mul(normalize(add(cross(n, dir), mul(dir, shift))), outward);
    const edgeOut = mul(
      normalize(sub(cross(n, other), mul(other, shift))),
      outward,
    );
    const sweep = Math.atan2(
      dot(cross(edgeIn, edgeOut), n),
      dot(edgeIn, edgeOut),
    );
    if (Math.abs(sweep) < 1e-12) continue;
    const edge = (Math.sqrt(1 + shift * shift) * width) / 2,
      dist = edge + 0.5 * aa;
    const center = vertex(end, 0, edge, shade);
    const rim = (k: number) => {
      const angle = (sweep * k) / 6;
      const v = add(
        mul(edgeIn, Math.cos(angle)),
        mul(cross(n, edgeIn), Math.sin(angle)),
      );
      return vertex(add(end, mul(v, dist)), dist, edge, shade);
    };
    view.reserveVertices(18);
    for (let j = 0; j < 6; j++) dst.push(...center, ...rim(j), ...rim(j + 1));
  }
}
export function expandVector(m: VMobject, view: View): VectorCommand {
  const fill: number[] = [],
    stroke: number[] = [],
    border: number[] = [];
  view = {
    ...view,
    normal: m.get_unit_normal(),
    strokeProgram: m.get_color_program("stroke"),
    shading: m.shading,
    distances: m.clip_planes.length ? (p) => m.clip_distances(p) : undefined,
    flat: m.flat_stroke || m.is_fixed_in_frame(),
  };
  const fc = (p: Vec3) => m.fill_color_at(p);
  const aa = Math.max(m.anti_alias_width * view.pixelSize, 1e-8);
  const unit = 0.01 * (m.stroke_width_in_scene_units ? 1 : view.scale);
  let offset = 0;
  const unitNormal = m.get_unit_normal();
  const fillProgram = m.get_color_program("fill");
  const fillShade = (p: Vec3) => {
    const base = fc(p);
    const color = fillProgram?.(base, p, unitNormal) ?? base;
    return view.light
      ? addLight(
          color,
          p,
          unitNormal,
          m.shading,
          view.cameraPosition,
          view.light,
        )
      : color;
  };
  const fillVertex = (p: Vec3, u = 0, v = 0, flag = 0) =>
    fill.push(
      ...view.clipPoint(p),
      ...fillShade(p),
      u,
      v,
      flag,
      0,
      ...(view.distances?.(p) ?? []),
    );
  for (const path of m.get_subpaths()) {
    const base = offset;
    offset += path.length + 1; // null handle between subpaths
    const first = path[0],
      last = path.at(-1);
    if (!first || !last || path.length < 3) continue;
    if (path.length % 2 === 0)
      throw new RangeError("Incomplete quadratic path");
    const closed = equal(first, last);
    for (let i = 0; i + 2 < path.length; i += 2) {
      const a = path[i],
        h = path[i + 1],
        b = path[i + 2];
      if (!a || !h || !b) throw new RangeError("Missing controls");
      if (equal(a, h)) continue;
      const prev = path[i - 1] ?? (closed ? path.at(-2) : undefined);
      const next = path[i + 3] ?? (closed ? path[1] : undefined);
      if (m.has_fill()) {
        view.reserveVertices(6);
        fillVertex(first);
        fillVertex(a);
        fillVertex(b);
        fillVertex(a, 0, 0, 1);
        fillVertex(h, 0.5, 0, 1);
        fillVertex(b, 1, 1, 1);
        strip(
          view,
          border,
          fc,
          m.fill_border_width * unit,
          aa,
          m.joint_roundness,
          a,
          h,
          b,
          sub(a, prev ?? last),
          sub(next ?? first, b),
        );
      }
      const width = m.stroke_width_at(base + i) * unit;
      const lastWidth = m.stroke_width_at(base + i + 2) * unit;
      const sc = m.get_stroke_rgba(base + i),
        ec = m.get_stroke_rgba(base + i + 2);
      if (
        (sc[3] !== 0 ||
          ec[3] !== 0 ||
          m.get_stroke_rgba(base + i + 1)[3] !== 0) &&
        (width !== 0 ||
          lastWidth !== 0 ||
          m.stroke_width_at(base + i + 1) !== 0)
      ) {
        strip(
          view,
          stroke,
          (_p, t) => {
            const channel = (k: 0 | 1 | 2 | 3) => sc[k] + t * (ec[k] - sc[k]);
            return [channel(0), channel(1), channel(2), channel(3)];
          },
          width,
          aa,
          m.joint_roundness,
          a,
          h,
          b,
          prev ? sub(a, prev) : ORIGIN,
          next ? sub(next, b) : ORIGIN,
          lastWidth,
        );
      }
    }
    const prev = path.at(-2),
      next = path[1];
    if (m.has_fill() && !closed && prev && next)
      strip(
        view,
        border,
        fc,
        m.fill_border_width * unit,
        aa,
        m.joint_roundness,
        last,
        midpoint(last, first),
        first,
        sub(last, prev),
        sub(next, first),
      );
  }
  return {
    kind: "vector",
    clipDistances: !!view.distances,
    depth_test: m.depth_test,
    fill: new Float32Array(fill),
    border: new Float32Array(border),
    stroke: new Float32Array(stroke),
    stroke_behind: m.stroke_behind,
  };
}

// renderer/drawing.py: VDrawing.can_follow. Count, border and cover are
// ordered passes over one contiguous run, never over a sorted material bin.
type VectorCommand = Extract<DrawCommand, { kind: "vector" }>;
export class VectorBatch {
  private run: VectorCommand[] = [];
  private previous?: VMobject;
  private uniforms?: Float32Array;
  constructor(private readonly output: DrawCommand[]) {}
  append(mob: VMobject, command: VectorCommand) {
    const previous = this.previous,
      last = this.run.at(-1);
    const uniforms = mob.get_uniforms().array,
      prior = this.uniforms;
    if (
      previous &&
      last &&
      (last.depth_test !== command.depth_test ||
        last.stroke_behind !== command.stroke_behind ||
        last.clipDistances !== command.clipDistances ||
        ((mob.has_fill() || previous.has_fill()) &&
          (!mob.fill_group || mob.fill_group !== previous.fill_group)) ||
        mob.get_color_program("stroke") !==
          previous.get_color_program("stroke") ||
        mob.get_color_program("fill") !== previous.get_color_program("fill") ||
        !prior ||
        prior.length !== uniforms.length ||
        !uniforms.every((v, i) => Object.is(v, prior[i])))
    )
      this.flush();
    this.previous = mob;
    this.uniforms = uniforms;
    this.run.push(command);
  }
  flush() {
    const first = this.run[0];
    if (!first) return;
    const pack = (field: "fill" | "border" | "stroke") => {
      const data = new Float32Array(
        this.run.reduce((n, c) => n + c[field].length, 0),
      );
      let offset = 0;
      for (const c of this.run) {
        data.set(c[field], offset);
        offset += c[field].length;
      }
      return data;
    };
    this.output.push(
      this.run.length === 1
        ? first
        : {
            ...first,
            fill: pack("fill"),
            border: pack("border"),
            stroke: pack("stroke"),
          },
    );
    this.run = [];
    this.previous = undefined;
    this.uniforms = undefined;
  }
}
