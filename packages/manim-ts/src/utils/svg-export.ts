import { FRAME_WIDTH, FRAME_HEIGHT } from "../constants.js";
import { midpoint, type Vec3 } from "./math.js";
import { VMobject } from "../mobject/types/vector.js";
function format(x: number) {
  if (!Number.isFinite(x)) throw new RangeError("Invalid SVG coordinate");
  return Object.is(x, -0) ? "-0" : String(Number(x.toPrecision(6)));
}
function coord([x, y]: Vec3) {
  return format(x) + "," + format(-y);
}
function close(a: Vec3, b: Vec3) {
  return a.every(
    (x, i) =>
      Math.abs(x - (b[i] ?? NaN)) <= 1e-4 + 1e-5 * Math.abs(b[i] ?? NaN),
  );
}
export function vmobject_to_svg(
  object: VMobject,
  pixel_width = 1920,
  pixel_height = 1080,
) {
  if (
    ![pixel_width, pixel_height].every((n) => Number.isSafeInteger(n) && n > 0)
  )
    throw new RangeError("Invalid export dimensions");
  const lines = [
    '<svg xmlns="http://www.w3.org/2000/svg"',
    '     viewBox="' +
      [-FRAME_WIDTH / 2, -FRAME_HEIGHT / 2, FRAME_WIDTH, FRAME_HEIGHT].join(
        " ",
      ) +
      '"',
    '     width="' + pixel_width + '" height="' + pixel_height + '">',
  ];
  for (const m of object.family_members_with_points()) {
    if (!(m instanceof VMobject))
      throw new TypeError("SVG export requires a vector family");
    const d: string[] = [];
    for (const path of m.get_subpaths()) {
      const first = path[0],
        last = path.at(-1);
      if (!first || !last) continue;
      d.push("M " + coord(first));
      for (let i = 0; i + 2 < path.length; i += 2) {
        const a = path[i],
          h = path[i + 1],
          b = path[i + 2];
        if (!a || !h || !b) throw new Error("Invalid subpath");
        d.push(
          (close(h, a) || close(h, midpoint(a, b))
            ? "L "
            : "Q " + coord(h) + " ") + coord(b),
        );
      }
      if (close(last, first)) d.push("Z");
    }
    if (!d.length) continue;
    const fill = m.get_fill_opacity(),
      stroke = m.get_stroke_opacity(),
      width = (m.get_stroke_width() * FRAME_WIDTH) / pixel_width;
    const paint = (value: string) => {
      if (!/^#[0-9a-f]{6}$/i.test(value))
        throw new TypeError("Expected RGB color");
      return value;
    };
    const attrs = [
      'd="' + d.join(" ") + '"',
      'fill="' + (fill > 0 ? paint(m.get_fill_color()) : "none") + '"',
    ];
    if (fill > 0 && fill < 1) attrs.push('fill-opacity="' + format(fill) + '"');
    if (stroke > 0 && width > 0) {
      attrs.push(
        'stroke="' + paint(m.get_stroke_color()) + '"',
        'stroke-width="' + format(width) + '"',
      );
      if (stroke < 1) attrs.push('stroke-opacity="' + format(stroke) + '"');
    } else attrs.push('stroke="none"');
    lines.push("  <path " + attrs.join(" ") + "/>");
  }
  return [...lines, "</svg>"].join("\n");
}
