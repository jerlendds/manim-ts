// The portable subset of inserts/finalize_color.wgsl runs at vertex expansion,
// before lighting. No input is passed to JS eval, a shell or a driver compiler.
import { get_colormap_list, rgb_gradient } from "../../utils/color.js";
import type { Vec3 } from "../../utils/math.js";
export const COLOR_INSERT = "///// INSERT COLOR FUNCTION HERE /////";
export type ColorTarget = "fill" | "stroke";
type Color = readonly [number, number, number, number];
export type ColorProgram = (color: Color, point: Vec3, normal: Vec3) => Color;
export class ShaderExpressionError extends SyntaxError {
  override name = "ShaderExpressionError";
  constructor(
    message: string,
    readonly offset: number,
  ) {
    super(message + " at offset " + offset);
  }
}
export function get_colormap_code(colors: readonly Vec3[]) {
  return (
    "array<vec3f, " +
    colors.length +
    ">(" +
    colors.map((rgb) => "vec3f(" + rgb.join(", ") + ")").join(", ") +
    ")"
  );
}
type Lanes = readonly number[];
type Op = (a: number, b: number, c: number) => number;
const functions = new Map<string, [number, Op]>([
  ["abs", [1, Math.abs]],
  ["saturate", [1, (x) => Math.min(1, Math.max(0, x))]],
  ["trunc", [1, Math.trunc]],
  ["inverseSqrt", [1, (x) => 1 / Math.sqrt(x)]],
  ["radians", [1, (x) => x * (Math.PI / 180)]],
  ["degrees", [1, (x) => x * (180 / Math.PI)]],
  ["sinh", [1, Math.sinh]],
  ["cosh", [1, Math.cosh]],
  ["tanh", [1, Math.tanh]],
  ["asinh", [1, Math.asinh]],
  ["acosh", [1, Math.acosh]],
  ["atanh", [1, Math.atanh]],
  ["sin", [1, Math.sin]],
  ["cos", [1, Math.cos]],
  ["tan", [1, Math.tan]],
  ["asin", [1, Math.asin]],
  ["acos", [1, Math.acos]],
  ["atan", [1, Math.atan]],
  ["atan2", [2, Math.atan2]],
  ["exp", [1, Math.exp]],
  ["exp2", [1, (a) => 2 ** a]],
  ["log", [1, Math.log]],
  ["log2", [1, Math.log2]],
  ["sqrt", [1, Math.sqrt]],
  ["floor", [1, Math.floor]],
  ["ceil", [1, Math.ceil]],
  ["sign", [1, Math.sign]],
  ["fract", [1, (a) => a - Math.floor(a)]],
  ["min", [2, (a, b) => Math.min(a, b)]],
  ["max", [2, (a, b) => Math.max(a, b)]],
  ["pow", [2, Math.pow]],
  ["clamp", [3, (x, a, b) => Math.min(b, Math.max(a, x))]],
  ["mix", [3, (a, b, t) => a * (1 - t) + b * t]],
  ["step", [2, (edge, x) => (x < edge ? 0 : 1)]],
  [
    "smoothstep",
    [
      3,
      (a, b, x) => {
        const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
        return t * t * (3 - 2 * t);
      },
    ],
  ],
]);
const binary = new Map<string, [number, Op]>([
  ["||", [-3, (a, b) => Number(!!a || !!b)]],
  ["&&", [-2, (a, b) => Number(!!a && !!b)]],
  ["<", [-1, (a, b) => Number(a < b)]],
  [">", [-1, (a, b) => Number(a > b)]],
  ["<=", [-1, (a, b) => Number(a <= b)]],
  [">=", [-1, (a, b) => Number(a >= b)]],
  ["==", [-1, (a, b) => Number(a === b)]],
  ["!=", [-1, (a, b) => Number(a !== b)]],
  ["+", [1, (a, b) => a + b]],
  ["-", [1, (a, b) => a - b]],
  ["*", [2, (a, b) => a * b]],
  ["/", [2, (a, b) => a / b]],
  ["%", [2, (a, b) => a % b]],
]);
function lane(values: Lanes, i: number) {
  const result = values[i];
  if (result === undefined) throw new RangeError("Invalid shader register");
  return result;
}
// Scalar registers keep the cost linear even when a vector or a let is reused.
class Compiler {
  private names = new Map<string, Lanes>([
    ["color", [0, 1, 2, 3]],
    ["color_in", [0, 1, 2, 3]],
    ["point", [4, 5, 6]],
    ["normal", [7, 8, 9]],
  ]);
  // Boolean lanes use 0/1 registers but never implicitly convert to f32.
  private readonly predicates = new WeakSet<Lanes>();
  private predicate(value: Lanes) {
    this.predicates.add(value);
    return value;
  }
  private readonly ops: (() => number)[] = [];
  private readonly registers: number[] = Array(10).fill(0);
  private readonly tokens: { value: string; position: number }[] = [];
  private cursor = 0;
  constructor(private readonly source: string) {
    if (source.length > 4096)
      throw new ShaderExpressionError(
        "Color source exceeds 4096 characters",
        4096,
      );
    const token =
      /\s+|\/\/[^\n]*|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?f?|[A-Za-z_]\w*|[-+*/%<>=!]=|&&|\|\||[-+*/%(),.=:;{}<>!]/gy;
    let offset = 0;
    while (offset < source.length) {
      const match = token.exec(source);
      if (!match)
        throw new ShaderExpressionError("Unsupported character", offset);
      const value = match[0];
      if (!/^\s|^\/\//.test(value))
        this.tokens.push({ value, position: offset });
      if (this.tokens.length > 512)
        throw new ShaderExpressionError("Too many tokens", offset);
      offset = token.lastIndex;
    }
  }
  private get current() {
    return this.tokens[this.cursor]?.value ?? "";
  }
  private error(message: string): never {
    throw new ShaderExpressionError(
      message,
      this.tokens[this.cursor]?.position ?? this.source.length,
    );
  }
  private take(expected?: string) {
    const value = this.current;
    if (!value || (expected && value !== expected))
      this.error("Expected " + (expected ?? "expression"));
    this.cursor++;
    return value;
  }
  private op(f: () => number) {
    if (this.ops.length >= 512)
      this.error("Color program exceeds 512 operations");
    this.ops.push(f);
    return this.ops.length + 9;
  }
  private apply(fn: Op, args: Lanes[]) {
    const width = Math.max(...args.map((v) => v.length));
    if (!args.every((v) => v.length === 1 || v.length === width))
      this.error("Incompatible vector sizes");
    const r = this.registers;
    return Array.from({ length: width }, (_, i) => {
      const [a = 0, b = 0, c = 0] = args.map((v) =>
        lane(v, v.length === 1 ? 0 : i),
      );
      return this.op(() => fn(lane(r, a), lane(r, b), lane(r, c)));
    });
  }
  private call(name: string, args: Lanes[]): Lanes {
    if (name === "select") {
      const [a, b, c] = args;
      if (
        args.length !== 3 ||
        !a ||
        !b ||
        !c ||
        !this.predicates.has(c) ||
        a.length !== b.length ||
        (c.length !== 1 && c.length !== a.length) ||
        this.predicates.has(a) !== this.predicates.has(b)
      )
        this.error("Invalid select operands");
      const result = this.apply((x, y, test) => (test ? y : x), args);
      return this.predicates.has(a) ? this.predicate(result) : result;
    }
    if (name === "all" || name === "any") {
      const [a] = args;
      if (args.length !== 1 || !a || !this.predicates.has(a))
        this.error("Expected boolean lanes");
      return this.predicate([
        this.op(() =>
          Number(
            name === "all"
              ? a.every((i) => lane(this.registers, i) !== 0)
              : a.some((i) => lane(this.registers, i) !== 0),
          ),
        ),
      ]);
    }
    if (args.some((v) => this.predicates.has(v)))
      this.error("Expected numeric operands for " + name);
    if (/^vec[234]f$/.test(name)) {
      const width = Number(name.charAt(3)),
        items = args.flat();
      if (items.length === 1) return Array<number>(width).fill(lane(items, 0));
      if (items.length !== width)
        this.error("Wrong component count for " + name);
      return items;
    }
    const [a, b] = args;
    if (name === "f32" && args.length === 1 && a?.length === 1) return a;
    if (name === "cross" || name === "reflect" || name === "distance") {
      if (args.length !== 2 || !a || !b || a.length !== b.length)
        this.error("Expected matching operands for " + name);
      if (name === "distance")
        return this.call("length", [this.apply((x, y) => x - y, [a, b])]);
      if (a.length < 2) this.error("Expected vectors for " + name);
      if (name === "reflect") {
        const dot = this.call("dot", [b, a]);
        const scale = this.apply((x) => 2 * x, [dot]);
        return this.apply(
          (x, y) => x - y,
          [a, this.apply((x, y) => x * y, [scale, b])],
        );
      }
      if (a.length !== 3) this.error("Expected vec3f operands for cross");
      const rotate = (v: Lanes, n: number) =>
        v.map((_, i) => lane(v, (i + n) % 3));
      const product = (i: number, j: number) =>
        this.apply((x, y) => x * y, [rotate(a, i), rotate(b, j)]);
      return this.apply((x, y) => x - y, [product(1, 2), product(2, 1)]);
    }
    if (a && (name === "length" || name === "normalize" || name === "dot")) {
      const dot = name === "dot";
      if (args.length !== (dot ? 2 : 1) || (dot && b?.length !== a.length))
        this.error("Invalid operands for " + name);
      const products = this.apply((x, y) => x * y, [a, b ?? a]);
      const sum = products.reduce((x, y) =>
        this.op(() => lane(this.registers, x) + lane(this.registers, y)),
      );
      if (dot) return [sum];
      const length = this.op(() => Math.sqrt(lane(this.registers, sum)));
      return name === "length"
        ? [length]
        : this.apply((x, y) => x / y, [a, [length]]);
    }
    const entry = functions.get(name);
    if (!entry) this.error("Unsupported function: " + name);
    if (args.length !== entry[0]) this.error("Wrong arity for " + name);
    return this.apply(entry[1], args);
  }
  private expression(depth = 0, min = -3): Lanes {
    if (depth > 32) this.error("Expression nesting exceeds 32");
    const key = this.take();
    let v: Lanes;
    if (key === "(") {
      v = this.expression(depth + 1);
      this.take(")");
    } else if (key === "true" || key === "false") {
      v = this.predicate([this.op(() => Number(key === "true"))]);
    } else if (key === "!" || key === "-") {
      const arg = this.expression(depth + 1, 3);
      if (this.predicates.has(arg) !== (key === "!"))
        this.error("Invalid unary operand");
      v =
        key === "!"
          ? this.predicate(this.apply((x) => 1 - x, [arg]))
          : this.apply((x) => -x, [arg]);
    } else if (/^[.\d]/.test(key)) {
      const value = Math.fround(Number(key.replace(/f$/, "")));
      if (!Number.isFinite(value)) this.error("Invalid f32 literal");
      v = [this.op(() => value)];
    } else if (this.current === "(") {
      this.take("(");
      const args: Lanes[] = [];
      if (!this.peek(")")) {
        do {
          args.push(this.expression(depth + 1));
          if (!this.peek(",")) break;
          this.take(",");
          if (this.peek(")")) break;
        } while (true);
      }
      this.take(")");
      v = this.call(key, args);
    } else v = this.names.get(key) ?? this.error("Unknown identifier: " + key);
    while (this.peek(".")) {
      this.take(".");
      const field = this.take();
      if (
        v.length < 2 ||
        !(/^[xyzw]{1,4}$/.test(field) || /^[rgba]{1,4}$/.test(field))
      )
        this.error("Invalid swizzle");
      const predicate = this.predicates.has(v);
      v = Array.from(
        field,
        (c) =>
          v["xyzwrgba".indexOf(c) % 4] ??
          this.error("Swizzle exceeds vector size"),
      );
      if (predicate) this.predicate(v);
    }
    while (true) {
      const operator = binary.get(this.current);
      if (!operator || operator[0] < min) break;
      const token = this.take();
      const rhs = this.expression(depth + 1, operator[0] + 1);
      const bool = this.predicates.has(v);
      if (bool !== this.predicates.has(rhs))
        this.error("Mismatched predicate operands");
      if (operator[0] < -1) {
        if (!bool || v.length !== 1 || rhs.length !== 1)
          this.error("Logical operators require scalar bool");
      } else if (bool && token !== "==" && token !== "!=")
        this.error("Expected numeric operands");
      if (operator[0] === -1 && v.length !== rhs.length)
        this.error("Comparison width mismatch");
      v = this.apply(operator[1], [v, rhs]);
      if (operator[0] < 0) this.predicate(v);
    }
    return v;
  }
  private peek(value: string): boolean {
    return this.current === value;
  }
  // Compile both branches to immutable registers. Merge only writes to
  // outer variables, so a branch-local let cannot escape its scope.
  private branch(writable: Set<string>, depth: number): boolean {
    if (depth > 32) this.error("Branch nesting exceeds 32");
    this.take("if");
    const condition = this.expression();
    if (condition.length !== 1 || !this.predicates.has(condition))
      this.error("Expected scalar bool condition");
    const outer = this.names;
    const block = () => {
      this.take("{");
      const assigned = this.statements(new Set(writable), depth);
      this.take("}");
      return assigned;
    };
    this.names = new Map(outer);
    const assignedYes = block(),
      yes = this.names;
    this.names = new Map(outer);
    let assignedNo = false;
    if (this.peek("else")) {
      this.take();
      assignedNo = this.peek("if") ? this.branch(writable, depth + 1) : block();
    }
    const no = this.names;
    this.names = outer;
    for (const id of writable) {
      const left = no.get(id),
        right = yes.get(id);
      if (left && right && left !== right)
        outer.set(id, this.call("select", [left, right, condition]));
    }
    return assignedYes || assignedNo;
  }
  private statements(writable: Set<string>, depth: number) {
    let assigned = false;
    while (this.current && !this.peek("}")) {
      if (this.peek("if")) {
        assigned = this.branch(writable, depth + 1) || assigned;
        continue;
      }
      const declaration =
        this.peek("let") || this.peek("var") ? this.take() : undefined;
      const id = this.take();
      const previous = this.names.get(id);
      let width = previous?.length;
      let predicate = previous ? this.predicates.has(previous) : undefined;
      if (declaration) {
        if (
          !/^[A-Za-z_]\w*$/.test(id) ||
          previous ||
          [
            "let",
            "var",
            "_",
            "fn",
            "if",
            "else",
            "return",
            "true",
            "false",
          ].includes(id)
        )
          this.error("Invalid or duplicate local: " + id);
        if (this.peek(":")) {
          this.take();
          const type = this.take();
          predicate = type === "bool";
          if (!predicate && type !== "f32" && !/^vec[234]f$/.test(type))
            this.error("Unsupported local type: " + type);
          width = predicate || type === "f32" ? 1 : Number(type.charAt(3));
        }
        if (declaration === "var") writable.add(id);
      } else if (!writable.has(id)) this.error("Not a mutable variable: " + id);
      let value: Lanes;
      if (declaration === "var" && width !== undefined && this.peek(";")) {
        value = Array<number>(width).fill(this.op(() => 0));
        if (predicate) this.predicate(value);
      } else {
        const token = this.take();
        const op = binary.get(token.slice(0, -1));
        if (
          token !== "=" &&
          (declaration || !previous || !op || !token.endsWith("="))
        )
          this.error("Expected assignment");
        value = this.expression();
        if (previous && op) {
          if (op[0] < 1 || predicate || this.predicates.has(value))
            this.error("Expected numeric compound assignment");
          value = this.apply(op[1], [previous, value]);
        }
      }
      this.take(";");
      if (predicate !== undefined && predicate !== this.predicates.has(value))
        this.error("Assignment type mismatch for " + id);
      if (width !== undefined && width !== value.length)
        this.error("Assignment width mismatch for " + id);
      this.names.set(id, value);
      if (id === "color") assigned = true;
    }
    return assigned;
  }
  compile(scalar: boolean) {
    let result: Lanes;
    if (scalar) result = this.expression();
    else {
      if (!this.statements(new Set(["color"]), 0))
        this.error("Expected assignment to color");
      result = this.names.get("color") ?? this.error("Missing color");
    }
    if (this.current) this.error("Unexpected token " + this.current);
    if (this.predicates.has(result) || result.length !== (scalar ? 1 : 4))
      this.error(scalar ? "Expected scalar value" : "Expected vec4f color");
    const r = this.registers,
      ops = this.ops;
    return (color: Color, point: Vec3, normal: Vec3) => {
      for (let i = 0; i < 10; i++)
        r[i] = Math.fround(
          i < 4
            ? lane(color, i)
            : i < 7
              ? lane(point, i - 4)
              : lane(normal, i - 7),
        );
      let index = 10;
      for (const op of ops) r[index++] = Math.fround(op());
      return result.map((i) => {
        const value = lane(r, i);
        if (!Number.isFinite(value))
          throw new RangeError("Non-finite shader output");
        return value;
      });
    };
  }
}
export function compileColorProgram(source: string): ColorProgram {
  const run = new Compiler(source).compile(false);
  return (color, point, normal) => {
    const r = run(color, point, normal);
    return [lane(r, 0), lane(r, 1), lane(r, 2), lane(r, 3)];
  };
}
export function xyzProgram(
  source: string,
  min: number,
  max: number,
  name: string,
) {
  const lo = Math.fround(min),
    hi = Math.fround(max);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi === lo)
    throw new RangeError("Expected distinct finite f32 colormap bounds");
  if (source.length > 4096)
    throw new ShaderExpressionError("XYZ source exceeds 4096 characters", 4096);
  // Token boundaries prevent corrupting identifiers such as exp and max.
  const expr = source.replace(/\b[xyz]\b/g, (c) => "point." + c);
  const run = new Compiler(expr).compile(true);
  const colors = get_colormap_list(name);
  const program: ColorProgram = (color, point, normal) => {
    const x = lane(run(color, point, normal), 0);
    const t = Math.fround(Math.fround(x - lo) / Math.fround(hi - lo));
    return [...rgb_gradient(colors, t), color[3]];
  };
  return {
    program,
    source:
      "color = vec4f(float_to_color(" +
      expr +
      ", " +
      lo +
      ", " +
      hi +
      ", " +
      get_colormap_code(colors) +
      "), color.a);",
  };
}
