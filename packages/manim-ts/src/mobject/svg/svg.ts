import { SVGStyles } from "./svg-style.js";
import { svgColor, scalar } from "./svg-color.js";
import { structural_key } from "../../utils/iterables.js";
// SVG strings to editable ManimGL shapes, not browser SVG drawing.
import {
  Circle,
  Line,
  Polygon,
  Polyline,
  Rectangle,
  RoundedRectangle,
} from "../geometry.js";
import { RIGHT, PI, type Vec3 } from "../../utils/math.js";
import { VMobject, type VectorStyle } from "../types/vector.js";
import { SVGHeight } from "./svgheight.js";
import { clearPathCache, scanPath, VMobjectFromSVGPath } from "./svgpath.js";
import { parseSVGXML, type SVGNode } from "./svgxml.js";
import {
  compose,
  parseTransform,
  transformPoint,
  type Affine,
} from "./svgtransform.js";

type PaintOptions = Pick<
  VectorStyle,
  | "color"
  | "fill_color"
  | "fill_opacity"
  | "stroke_color"
  | "stroke_width"
  | "stroke_opacity"
>;
export interface SVGOptions extends PaintOptions {
  svg_string: string;
  should_center?: boolean;
  height?: number | null;
  width?: number | null;
  svg_default?: PaintOptions & { opacity?: number };
  path_string_config?: VectorStyle;
}
type Paint = Record<string, string>;
export { parseSVGXML, type SVGNode } from "./svgxml.js";
export type { Affine } from "./svgtransform.js";
export interface SVGGraphic {
  node: SVGNode;
  paint: Readonly<Paint>;
  matrix: Affine;
}
export interface SVGRect {
  x: number;
  y: number;
  width: number;
  height: number;
  rx: number;
  ry: number;
}
export interface SVGEllipse {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
}
export interface SVGSimpleLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}
export type SVGInput = Omit<SVGOptions, "svg_string"> & {
  svg_string?: string;
  file_name?: string;
  read_svg?: (name: string) => string;
};
function defaults(opts: SVGOptions["svg_default"] = {}): Paint {
  const {
    color,
    opacity,
    fill_color,
    fill_opacity,
    stroke_color,
    stroke_width,
    stroke_opacity,
    ...unknown
  } = opts;
  if (Object.keys(unknown).length)
    throw new TypeError("Unsupported SVG default");
  const result: Paint = {};
  const values = {
    fill: fill_color ?? color,
    "fill-opacity": fill_opacity ?? opacity,
    stroke: stroke_color ?? color,
    "stroke-opacity": stroke_opacity ?? opacity,
    "stroke-width": stroke_width,
  };
  for (const [key, value] of Object.entries(values))
    if (value != null) result[key] = String(value);
  return result;
}
const fields = new Set([
  "fill",
  "stroke",
  "fill-opacity",
  "stroke-opacity",
  "stroke-width",
  "opacity",
  "fill-rule",
  "display",
  "transform",
  "color",
]);
const attrs = new Map<string, readonly string[]>(
  Object.entries({
    g: [],
    defs: [],
    path: ["d"],
    text: ["x", "y", "font-family", "font-size", "text-anchor"],
    use: ["href", "xlink:href", "x", "y"],
    line: ["x1", "y1", "x2", "y2"],
    rect: ["x", "y", "width", "height", "rx", "ry"],
    circle: ["cx", "cy", "r"],
    ellipse: ["cx", "cy", "rx", "ry"],
    polygon: ["points"],
    polyline: ["points"],
  }),
);
function style(node: SVGNode, parent: Paint, styles: SVGStyles) {
  const result = { ...parent };
  delete result.transform;
  const set = (key: string, value: string) => {
    if (!fields.has(key)) throw new TypeError("Unsupported SVG style " + key);
    // The pin never forwards fill-rule to VMobject; both SVG rules use
    // the same oriented contours in the ManimGL renderer.
    if (
      key === "fill-rule" &&
      !["nonzero", "evenodd", "inherit"].includes(value)
    )
      throw new TypeError("Invalid SVG fill-rule");
    // svgelements applies separate fill/stroke alpha, not the group opacity.
    if (key === "opacity") {
      scalar(value);
      return;
    }
    if (value !== "inherit") result[key] = value;
  };
  const allowed = attrs.get(node.tag);
  if (!allowed && node.tag !== "svg")
    throw new TypeError("Unsupported SVG element: " + node.tag);
  for (const [key, value] of Object.entries(node.attrs)) {
    if (fields.has(key)) {
      if (node.tag !== "svg" || key !== "color") set(key, value.trim());
    } else if (
      node.tag !== "svg" &&
      !allowed?.includes(key) &&
      !["style", "class", "id", "xmlns", "xmlns:xlink"].includes(key)
    )
      throw new TypeError("Unsupported SVG attribute: " + key);
  }
  styles.apply(node, set);
  for (const key of ["fill", "stroke"])
    if (result[key]?.toLowerCase() === "currentcolor")
      result[key] = result.color ?? "black";
  return result;
}
function shape(
  node: SVGNode,
  root: SVGNode,
  host?: SVGMobject,
  measure?: SVGHeight,
) {
  const a = node.attrs;
  const get = (key: string) => scalar(a[key] ?? "0", true);
  const size = (key: string) => {
    const v = get(key);
    if (v < 0) throw new RangeError("Negative SVG dimension");
    return v;
  };
  switch (node.tag) {
    case "text":
      if (!host?.text_to_mobject) throw new TypeError("Unsupported SVG text");
      return host.text_to_mobject(node);
    case "path":
      if (measure) return scanPath(a.d ?? "", undefined, measure);
      return host?.path_to_mobject(node, root);
    case "line":
      if (measure) {
        measure.point([get("x1"), get("y1"), 0]);
        measure.point([get("x2"), get("y2"), 0]);
        return;
      }
      return host?.line_to_mobject({
        x1: get("x1"),
        y1: get("y1"),
        x2: get("x2"),
        y2: get("y2"),
      });
    case "rect": {
      const width = size("width"),
        height = size("height");
      const rx = Math.min(width / 2, size(a.rx === undefined ? "ry" : "rx"));
      const ry = Math.min(height / 2, size(a.ry === undefined ? "rx" : "ry"));
      if (!width || !height) return;
      if (measure) {
        for (const x of [get("x"), get("x") + width])
          for (const y of [get("y"), get("y") + height])
            measure.point([x, y, 0]);
        return;
      }
      return host?.rect_to_mobject({
        x: get("x"),
        y: get("y"),
        width,
        height,
        rx,
        ry,
      });
    }
    case "ellipse":
    case "circle": {
      const rx = size(node.tag === "circle" ? "r" : "rx"),
        ry = size(node.tag === "circle" ? "r" : "ry");
      if (!rx || !ry) return;
      if (measure) return measure.ellipse([get("cx"), get("cy"), 0], rx, ry);
      return host?.ellipse_to_mobject({ cx: get("cx"), cy: get("cy"), rx, ry });
    }
    case "polygon":
    case "polyline": {
      const list = (a.points ?? "").trim();
      if (!list) return;
      const values = list.split(/[\s,]+/).map((v) => scalar(v));
      if (values.length % 2 || values.length > 8192)
        throw new RangeError("Invalid or excessive SVG coordinate pairs");
      const points: Vec3[] = [];
      for (let i = 0; i < values.length; i += 2) {
        const x = values[i],
          y = values[i + 1];
        if (x === undefined || y === undefined)
          throw new RangeError("Missing SVG point");
        points.push([x, y, 0]);
      }
      if (measure) return points.forEach((p) => measure.point(p));
      return node.tag === "polygon"
        ? host?.polygon_to_mobject(points)
        : host?.polyline_to_mobject(points);
    }
    default:
      throw new TypeError("Unsupported SVG shape");
  }
}
const identity: Affine = [1, 0, 0, 1, 0, 0];
// Keep pristine pre-flip copies. Never hand a cache entry to an animation.
const svgCache = new Map<string, { parts: VMobject[]; weight: number }>();
let cacheWeight = 0;
const maxWeight = 16 * 1024 * 1024;
export function clear_svg_cache() {
  clearPathCache();
  svgCache.clear();
  cacheWeight = 0;
}
export class SVGMobject extends VMobject {
  get hash_seed(): readonly unknown[] {
    return [
      this.constructor.name,
      this.svg_default,
      this.path_string_config,
      this.svg_string,
    ];
  }

  protected get default_height(): number | undefined {
    return 2;
  }
  private readonly codec: typeof SVGMobject;
  private readonly read_svg?: (name: string) => string;
  readonly file_name: string;
  readonly svg_string: string;
  readonly svg_default: NonNullable<SVGOptions["svg_default"]>;
  readonly path_string_config: VectorStyle;
  constructor(input: SVGInput | SVGMobject) {
    super();
    this.codec = new.target;
    // A prepared SVG already has oriented, fitted and styled paths. Copy
    // these rather than parsing the XML again or sharing mutable children.
    if (input instanceof SVGMobject) {
      this.read_svg = input.read_svg;
      this.file_name = input.file_name;
      this.svg_string = input.svg_string;
      this.svg_default = { ...input.svg_default };
      this.path_string_config = { ...input.path_string_config };
      this.add(...input.submobjects.map((part) => part.copy()));
      this.match_style(input, false);
      return;
    }
    const {
      svg_string = "",
      file_name = "",
      read_svg,
      should_center = true,
      height,
      width,
      svg_default = {},
      path_string_config = {},
      color,
      fill_color,
      fill_opacity,
      stroke_color,
      stroke_width,
      stroke_opacity,
      ...unknown
    } = input;
    if (Object.keys(unknown).length)
      throw new TypeError("Unsupported SVGMobject option");
    this.read_svg = read_svg;
    this.file_name = file_name;
    this.svg_string = svg_string || this.file_name_to_svg_string(file_name);
    if (!this.svg_string) throw new TypeError("Expected nonempty SVG data");
    this.svg_default = { ...svg_default };
    this.path_string_config = { ...path_string_config };
    this.init_svg_mobject();
    this.ensure_positive_orientation();
    const initial = this.get_height();
    if (should_center) this.center();
    const fit = (current: number, target: number) => {
      if (!Number.isFinite(target)) throw new RangeError("Invalid SVG size");
      if (current) this.scale(target / current);
    };
    const target = height || this.default_height;
    if (target !== undefined) fit(initial, target);
    if (width) fit(this.get_width(), width);
    if (initial > 0)
      this.scale_stroke_widths((100 * this.get_height()) / initial);
    this.set_fill(color ?? fill_color, fill_opacity);
    this.set_stroke(color ?? stroke_color, stroke_width, stroke_opacity);
  }
  scale_stroke_widths(factor: number) {
    for (const m of this.family_members_with_points())
      if (m instanceof VMobject)
        m.set_stroke(
          undefined,
          m.get_stroke_width() * factor,
          undefined,
          undefined,
          undefined,
          false,
        );
  }
  init_svg_mobject() {
    // A subclass parser may depend on extra state. The built-in parser's
    // complete inputs are available even during derived-class construction.
    if (!this.uses_default_parser() || this.svg_string.length > 1_000_000) {
      this.add(...this.mobjects_from_svg_string(this.svg_string));
    } else {
      const key = structural_key([
        this.constructor.name,
        this.svg_default,
        this.path_string_config,
        this.svg_string,
      ]);
      const cached = svgCache.get(key);
      if (cached) {
        svgCache.delete(key);
        svgCache.set(key, cached);
        this.add(...cached.parts.map((m) => m.copy()));
      } else {
        const parts = this.mobjects_from_svg_string(this.svg_string);
        const weight =
          key.length * 2 +
          parts.reduce(
            (total, m) => total + 1024 + 128 * m.get_num_points(),
            0,
          );
        if (weight <= maxWeight) {
          while (cacheWeight + weight > maxWeight || svgCache.size >= 128) {
            const oldest = svgCache.entries().next();
            if (oldest.done) break;
            svgCache.delete(oldest.value[0]);
            cacheWeight -= oldest.value[1].weight;
          }
          svgCache.set(key, { weight, parts: parts.map((m) => m.copy()) });
          cacheWeight += weight;
        }
        this.add(...parts);
      }
    }
    this.rotate(PI, RIGHT);
  }
  private uses_default_parser() {
    const hooks = [
      "mobjects_from_svg_string",
      "modify_xml_tree",
      "generate_config_style_dict",
      "mobjects_from_svg",
      "path_to_mobject",
      "line_to_mobject",
      "rect_to_mobject",
      "ellipse_to_mobject",
      "polygon_to_mobject",
      "polyline_to_mobject",
    ] as const;
    return (
      hooks.every((name) => this[name] === SVGMobject.prototype[name]) &&
      this.codec.handle_transform === SVGMobject.handle_transform &&
      this.codec.apply_style_to_mobject === SVGMobject.apply_style_to_mobject
    );
  }
  file_name_to_svg_string(file_name: string) {
    if (!file_name) throw new TypeError("Expected file_name or svg_string");
    if (!this.read_svg)
      throw new TypeError(
        "Supply read_svg or use readSVG from manim-ts/assets",
      );
    return this.read_svg(file_name);
  }
  generate_config_style_dict() {
    return defaults(this.svg_default);
  }
  modify_xml_tree(root: SVGNode): SVGNode {
    if (root.tag !== "svg") throw new TypeError("Expected SVG root");
    const style: Paint = {};
    for (const key of [
      "fill",
      "fill-opacity",
      "stroke",
      "stroke-opacity",
      "stroke-width",
      "style",
    ]) {
      const v = root.attrs[key];
      if (v !== undefined) style[key] = v;
    }
    return {
      tag: "svg",
      attrs: {},
      children: [
        {
          tag: "g",
          attrs: this.generate_config_style_dict(),
          children: [{ tag: "g", attrs: style, children: root.children }],
        },
      ],
    };
  }
  mobjects_from_svg_string(source: string) {
    return this.mobjects_from_svg(this.modify_xml_tree(parseSVGXML(source)));
  }
  mobjects_from_svg(svg: SVGNode): VMobject[] {
    return documentShapes(svg, this, this.codec);
  }
  static handle_transform(mob: VMobject, matrix: Affine) {
    return mob.apply_function((p) => transformPoint(matrix, p));
  }
  static apply_style_to_mobject(
    mob: VMobject,
    { paint: p, matrix: t }: SVGGraphic,
  ) {
    const resolve = (key: string) => {
      const raw = p[key] ?? (key === "fill" ? "black" : "none");
      return svgColor(
        raw.toLowerCase() === "currentcolor" ? (p.color ?? "black") : raw,
        p[key + "-opacity"],
      );
    };
    const fill = resolve("fill"),
      stroke = resolve("stroke");
    const width = scalar(p["stroke-width"] ?? "1", true);
    if (width < 0) throw new RangeError("Negative stroke width");
    mob.set_fill(fill?.color, fill?.opacity ?? 0);
    mob.set_stroke(
      stroke?.color,
      stroke ? width * Math.sqrt(Math.abs(t[0] * t[3] - t[1] * t[2])) : 0,
      stroke?.opacity,
    );
    return mob;
  }
  // The Python parser skips text; allow hosts with prepared outlines to
  // supply glyphs without selecting an implicit font or system dependency.
  text_to_mobject?(text: SVGNode): VMobject | undefined;
  path_to_mobject(path: SVGNode, _svg: SVGNode): VMobject {
    return new VMobjectFromSVGPath(path.attrs.d ?? "", this.path_string_config);
  }
  line_to_mobject({ x1, y1, x2, y2 }: SVGSimpleLine) {
    return new Line([x1, y1, 0], [x2, y2, 0]);
  }
  rect_to_mobject({ x, y, width, height, rx, ry }: SVGRect) {
    const box =
      rx && ry
        ? new RoundedRectangle({
            width,
            height: (height * rx) / ry,
            corner_radius: rx,
          }).stretch_to_fit_height(height)
        : new Rectangle({ width, height });
    return box.shift([x + width / 2, y + height / 2, 0]);
  }
  ellipse_to_mobject({ cx, cy, rx, ry }: SVGEllipse) {
    return new Circle({ radius: rx })
      .stretch_to_fit_height(2 * ry)
      .shift([cx, cy, 0]);
  }
  polygon_to_mobject(points: Vec3[]) {
    return new Polygon(points);
  }
  polyline_to_mobject(points: Vec3[]) {
    return new Polyline(points);
  }
}
export function get_svg_content_height(svg_string: string) {
  const measure = new SVGHeight();
  documentShapes(parseSVGXML(svg_string), undefined, SVGMobject, measure);
  return measure.height;
}
function documentShapes(
  root: SVGNode,
  host: SVGMobject | undefined,
  codec: typeof SVGMobject,
  measure?: SVGHeight,
) {
  if (root.tag !== "svg") throw new TypeError("Expected SVG root");
  const styles = new SVGStyles();
  const ids = new Map<string, SVGNode>();
  let indexed = 0;
  function index(node: SVGNode, depth = 0) {
    if (depth > 132 || ++indexed > 100004)
      throw new RangeError("Recursive or excessive SVG tree");
    if (node.attrs.id) {
      if (ids.has(node.attrs.id)) throw new TypeError("Duplicate SVG id");
      ids.set(node.attrs.id, node);
    }
    for (const child of node.children) index(child, depth + 1);
  }
  index(root);
  const parts: VMobject[] = [];
  let visits = 0,
    points = 0,
    inputCost = 0;
  const active = new Set<SVGNode>();
  const seenDefs = new Set<SVGNode>();
  function readDefs(node: SVGNode) {
    if (seenDefs.has(node)) return;
    seenDefs.add(node);
    if (node.tag === "style") styles.add(node);
    else for (const child of node.children) readDefs(child);
  }
  const visit = (
    node: SVGNode,
    parent: Affine,
    inherited: Paint,
    depth: number,
  ) => {
    if (depth > 64 || ++visits > 16384 || active.has(node))
      throw new RangeError("Recursive or excessive SVG expansion");
    if (["title", "desc", "metadata"].includes(node.tag)) return;
    if (node.tag === "defs" || node.tag === "style") return readDefs(node);
    if (node.tag === "svg")
      throw new TypeError("Nested SVG viewports are unsupported");
    inputCost += Object.values(node.attrs).reduce((s, v) => s + v.length, 0);
    if (inputCost > 2_000_000)
      throw new RangeError("SVG expansion input budget");
    const paint = style(node, inherited, styles);
    if (paint.display?.toLowerCase() === "none") return;
    const t = paint.transform
      ? compose(parent, parseTransform(paint.transform))
      : parent;
    active.add(node);
    if (node.tag === "g") {
      for (const child of node.children) visit(child, t, paint, depth + 1);
    } else if (node.tag === "use") {
      const ref = node.attrs.href ?? node.attrs["xlink:href"];
      const target = ref?.startsWith("#") ? ids.get(ref.slice(1)) : undefined;
      if (!target) throw new TypeError("Missing local SVG reference");
      visit(
        target,
        compose(t, [
          1,
          0,
          0,
          1,
          scalar(node.attrs.x ?? "0", true),
          scalar(node.attrs.y ?? "0", true),
        ]),
        paint,
        depth + 1,
      );
    } else {
      if (
        node.children.some(
          (c) => !["desc", "title", "metadata"].includes(c.tag),
        )
      )
        throw new TypeError("Unexpected SVG shape child");
      if (measure) measure.matrix = t;
      const m = shape(node, root, host, measure);
      if (m?.has_points()) {
        points += m.get_num_points();
        if (points > 250000 || parts.length >= 4096)
          throw new RangeError("SVG geometry budget");
        codec.apply_style_to_mobject(m, { node, paint, matrix: t });
        if (t !== identity) codec.handle_transform(m, t);
        parts.push(m);
      }
    }
    active.delete(node);
  };
  const paint = measure ? {} : style(root, {}, styles);
  for (const child of root.children) visit(child, identity, paint, 1);
  return parts;
}
