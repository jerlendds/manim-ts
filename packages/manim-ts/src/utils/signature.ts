// Python inspect.signature has no general JS equivalent. Read simple emitted
// parameter lists without executing defaults or relying on Function.length
// (which truncates the list at its first default parameter).
type Callable = (...args: never[]) => unknown;
interface Signature {
  names: readonly string[];
  required: number;
  rest: boolean;
}
const signatures = new WeakMap<Callable, Signature | null>();
const id = /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u;
function inspect(fn: Callable): Signature | null {
  const text = Function.prototype.toString.call(fn).trimStart();
  const single =
    /^(?:async\s+)?([\p{ID_Start}_$][\p{ID_Continue}$]*)\s*=>/u.exec(text)?.[1];
  if (single)
    return { names: Object.freeze([single]), required: 1, rest: false };
  const open = text.indexOf("(");
  if (
    open < 0 ||
    open > 1024 ||
    text.includes("[native code]") ||
    text.startsWith("class ")
  )
    return null;
  const names: string[] = [];
  let required = 0,
    rest = false,
    name = "",
    optional = false;
  const end: string[] = [];
  for (let i = open + 1; i < text.length && i < 16384; i++) {
    const ch = text.charAt(i);
    if (ch === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      if (close < 0) return null;
      i = close + 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      const close = text.indexOf("\n", i + 2);
      if (close < 0) return null;
      i = close;
      continue;
    }
    // Reject ambiguous regex, template and destructuring syntax rather than
    // guessing where a callback body or a default expression ends.
    if (ch === "/" || ch === "\x60") return null;
    if (ch === "'" || ch === '"') {
      if (!optional) return null;
      const quote = ch;
      while (++i < text.length && i < 16384 && text[i] !== quote)
        if (text[i] === "\\") i++;
      continue;
    }
    if (!end.length && (ch === "," || ch === ")")) {
      let value = name.trim();
      if (value) {
        if (value.startsWith("...")) {
          rest = true;
          value = value.slice(3).trim();
        }
        if (!id.test(value)) return null;
        names.push(value);
        if (!optional && !rest) required = names.length;
      } else if (ch === ",") return null;
      if (ch === ")") return { names: Object.freeze(names), required, rest };
      name = "";
      optional = false;
    } else if (ch === "=" && !end.length) optional = true;
    else if (!optional) name += ch;
    else if (ch === "(" || ch === "[" || ch === "{")
      end.push(ch === "(" ? ")" : ch === "[" ? "]" : "}");
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (end.pop() !== ch) return null;
    }
  }
  return null;
}
function signature(fn: Callable) {
  const previous = signatures.get(fn);
  if (previous !== undefined) return previous;
  const result = inspect(fn);
  signatures.set(fn, result);
  return result;
}
export function get_parameters(fn: Callable) {
  const params = signature(fn);
  if (!params)
    throw new TypeError("Parameter names unavailable for this callback");
  return params.names;
}
export function get_num_args(fn: Callable) {
  const parsed = signature(fn);
  return parsed ? parsed.names.length - Number(parsed.rest) : fn.length;
}
export function accepts_two_arguments(fn: Callable) {
  const parsed = signature(fn);
  return parsed
    ? parsed.required <= 2 && (parsed.rest || parsed.names.length >= 2)
    : fn.length === 2;
}
