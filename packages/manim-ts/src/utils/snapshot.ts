// Trusted, version-local snapshots. Only the receiver supplies prototypes;
// no module lookup, class construction or evaluation is performed on load.
type Atom =
  number | string | boolean | null | { ref: number } | { special: string };
type Entry = [string, Atom];
type Node = [string, Entry[]];
const arrays = {
  Uint8Array,
  Uint8ClampedArray,
  Uint16Array,
  Uint32Array,
  Int8Array,
  Int16Array,
  Int32Array,
  Float32Array,
  Float64Array,
};

export function encodeSnapshot(root: object, managed: (o: object) => boolean) {
  const ids = new Map<object, number>();
  const nodes: Node[] = [];
  function encode(value: unknown): Atom {
    if (value === undefined) return { special: "undefined" };
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean"
    )
      return value;
    if (typeof value === "number")
      return Number.isFinite(value) && !Object.is(value, -0)
        ? value
        : { special: Object.is(value, -0) ? "-0" : String(value) };
    if (typeof value !== "object")
      throw new TypeError("Cannot serialize functions or symbols");
    const id = ids.get(value);
    if (id !== undefined) return { ref: id };
    const ref = nodes.length;
    ids.set(value, ref);
    const entries: Entry[] = [];
    const kind = managed(value)
      ? "mob:" + value.constructor.name
      : Array.isArray(value)
        ? "Array"
        : Object.getPrototypeOf(value) === null
          ? "dict"
          : value.constructor.name;
    if (
      !managed(value) &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null &&
      !(value instanceof Set) &&
      !(value instanceof Map) &&
      !(ArrayBuffer.isView(value) && Object.hasOwn(arrays, kind))
    )
      throw new TypeError("Unsupported snapshot resource: " + kind);
    nodes.push([kind, entries]);
    if (value instanceof Set || value instanceof Map) {
      for (const item of value) entries.push(["", encode(item)]);
    } else {
      for (const [key, v] of Object.entries(value))
        entries.push([key, encode(v)]);
    }
    return { ref };
  }
  encode(root);
  return new TextEncoder().encode(
    JSON.stringify({ format: "manim-ts/1", nodes }),
  );
}

export function decodeSnapshot<T extends object>(
  data: Uint8Array,
  receiver: T,
  family: readonly object[],
): T {
  const { format, nodes }: { format: string; nodes: Node[] } = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(data),
  );
  if (
    format !== "manim-ts/1" ||
    !Array.isArray(nodes) ||
    nodes[0]?.[0] !== "mob:" + receiver.constructor.name
  )
    throw new TypeError("Incompatible mobject snapshot");
  const prototypes = new Map(
    family.map((o) => ["mob:" + o.constructor.name, Object.getPrototypeOf(o)]),
  );
  const objects: object[] = nodes.map(([kind, entries]) => {
    if (prototypes.has(kind)) return Object.create(prototypes.get(kind));
    if (kind === "Object") return {};
    if (kind === "dict") return Object.create(null);
    if (kind === "Array") return [];
    if (kind === "Map") return new Map();
    if (kind === "Set") return new Set();
    if (Object.hasOwn(arrays, kind))
      return new arrays[kind as keyof typeof arrays](entries.length);
    throw new TypeError("Snapshot class not present on receiver: " + kind);
  });
  function decode(atom: Atom): unknown {
    if (atom === null || typeof atom !== "object") return atom;
    if ("ref" in atom) {
      if (!Number.isInteger(atom.ref) || !objects[atom.ref])
        throw new TypeError("Invalid snapshot reference");
      return objects[atom.ref];
    }
    if (atom.special === "undefined") return undefined;
    if (["NaN", "Infinity", "-Infinity", "-0"].includes(atom.special))
      return Number(atom.special);
    throw new TypeError("Invalid snapshot value");
  }
  // Populate tuple nodes before reading map entries.
  for (const [i, [, entries]] of nodes.entries()) {
    const target = objects[i]!;
    if (target instanceof Map || target instanceof Set) continue;
    for (const [key, atom] of entries) {
      if (key === "__proto__" || key === "constructor")
        throw new TypeError("Invalid snapshot field");
      Object.defineProperty(target, key, {
        value: decode(atom),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  for (const [i, [, entries]] of nodes.entries()) {
    const target = objects[i]!;
    if (target instanceof Map)
      for (const [, atom] of entries) {
        const pair = decode(atom);
        if (!Array.isArray(pair) || pair.length !== 2)
          throw new TypeError("Invalid snapshot pair");
        target.set(pair[0], pair[1]);
      }
    if (target instanceof Set)
      for (const [, atom] of entries) target.add(decode(atom));
  }
  return objects[0] as T;
}
