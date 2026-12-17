// Column-vector convention of SVGMobject.handle_transform and svgelements.Matrix.
import type { Vec3 } from "../../utils/math.js";
export type Affine = readonly [number, number, number, number, number, number];
function finite<T extends readonly number[]>(values: T): T {
  if (!values.every(Number.isFinite))
    throw new RangeError("Nonfinite SVG transform");
  return values;
}
export function compose(
  [a, b, c, d, e, f]: Affine,
  [i, j, k, l, x, y]: Affine,
): Affine {
  return finite<Affine>([
    a * i + c * j,
    b * i + d * j,
    a * k + c * l,
    b * k + d * l,
    a * x + c * y + e,
    b * x + d * y + f,
  ]);
}
export function transformPoint(
  [a, b, c, d, e, f]: Affine,
  [x, y, z]: Vec3,
): Vec3 {
  return finite<Vec3>([a * x + c * y + e, b * x + d * y + f, z]);
}
function operation(name: string, args: number[]): Affine {
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = args;
  const n = args.length;
  switch (name) {
    case "matrix":
      if (n === 6) return [a, b, c, d, e, f];
      break;
    case "translate":
      if (n === 1 || n === 2) return [1, 0, 0, 1, a, b];
      break;
    case "translatex":
      if (n === 1) return [1, 0, 0, 1, a, 0];
      break;
    case "translatey":
      if (n === 1) return [1, 0, 0, 1, 0, a];
      break;
    case "scale":
      if (n === 1 || n === 2) return [a, 0, 0, n === 1 ? a : b, 0, 0];
      break;
    case "scalex":
      if (n === 1) return [a, 0, 0, 1, 0, 0];
      break;
    case "scaley":
      if (n === 1) return [1, 0, 0, a, 0, 0];
      break;
    case "rotate":
    case "skewx":
    case "skewy":
    case "skew": {
      const first = name === "skew" ? 2 : 1;
      if (n < first || n > first + 2) break;
      const x = args[first] ?? 0,
        y = args[first + 1] ?? 0;
      const m: Affine =
        name === "rotate"
          ? [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]
          : [
              1,
              name === "skewx" ? 0 : Math.tan(first === 2 ? b : a),
              name === "skewy" ? 0 : Math.tan(a),
              1,
              0,
              0,
            ];
      return compose([1, 0, 0, 1, x, y], compose(m, [1, 0, 0, 1, -x, -y]));
    }
  }
  throw new SyntaxError("Unsupported SVG transform or arity: " + name);
}
export function parseTransform(s: string): Affine {
  if (s.length > 65536) throw new RangeError("SVG transform length limit");
  const whitespace = /[ \r\n\t]*/y,
    fn = /([A-Za-z]+)[ \r\n\t]*\(/y;
  const parameter =
    /([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(deg|rad|grad|turn|px)?/iy;
  let i = 0,
    count = 0;
  const skip = () => {
    whitespace.lastIndex = i;
    whitespace.exec(s);
    i = whitespace.lastIndex;
  };
  function error(): never {
    throw new SyntaxError("Malformed SVG transform near offset " + i);
  }
  let result: Affine = [1, 0, 0, 1, 0, 0];
  skip();
  while (i < s.length) {
    if (++count > 1024) throw new RangeError("SVG transform count limit");
    fn.lastIndex = i;
    const name = fn.exec(s)?.[1]?.toLowerCase();
    if (!name) error();
    i = fn.lastIndex;
    skip();
    const args: number[] = [];
    while (true) {
      parameter.lastIndex = i;
      const token = parameter.exec(s);
      if (!token || args.length === 6) error();
      i = parameter.lastIndex;
      const unit = token[2]?.toLowerCase();
      let value = Number(token[1]);
      if (!Number.isFinite(value))
        throw new RangeError("Nonfinite SVG transform");
      if (
        (name === "rotate" || name.startsWith("skew")) &&
        args.length < (name === "skew" ? 2 : 1)
      ) {
        if (unit === "px") error();
        value *=
          unit === "rad"
            ? 1
            : unit === "turn"
              ? 2 * Math.PI
              : unit === "grad"
                ? Math.PI / 200
                : Math.PI / 180;
      } else if (
        unit &&
        (unit !== "px" || name === "matrix" || name.startsWith("scale"))
      )
        error();
      args.push(value);
      skip();
      if (s[i] === ")") {
        i++;
        break;
      }
      if (s[i] === ",") {
        i++;
        skip();
      } else if (i === parameter.lastIndex && s[i] !== "+" && s[i] !== "-")
        error();
    }
    result = compose(result, operation(name, args));
    skip();
    if (s[i] === ",") {
      i++;
      skip();
      if (i === s.length) error();
    }
  }
  return result;
}
