// A graph traversal rather than JSON or structuredClone: functions are
// references and a shared child must stay shared by its copied parents.
export const copyResource = Symbol("copyResource");
interface Resource {
  [copyResource](): object;
}
function resource(value: object): value is Resource {
  return copyResource in value && typeof value[copyResource] === "function";
}

/** Fill a constructor-free shell, preserving aliases, descriptors and cycles.
 * Foreign host objects are references unless they supply a resource hook. */
export function copyGraph<T extends object>(
  source: T,
  target: T,
  managed: (value: object) => boolean,
  detached: ReadonlyMap<PropertyKey, unknown>,
): T {
  const seen = new Map<object, object>([[source, target]]);
  const work: [object, object][] = [[source, target]];
  function clone(value: unknown): unknown {
    if (value === null || typeof value !== "object") return value;
    const known = seen.get(value);
    if (known) return known;
    let result: object;
    if (resource(value)) result = value[copyResource]();
    else if (
      value instanceof ArrayBuffer ||
      ArrayBuffer.isView(value) ||
      value instanceof RegExp ||
      value instanceof Date
    )
      result = structuredClone(value);
    else if (value instanceof Map) {
      const copy = new Map<unknown, unknown>();
      seen.set(value, copy);
      for (const [k, v] of value) copy.set(clone(k), clone(v));
      return copy;
    } else if (value instanceof Set) {
      const copy = new Set<unknown>();
      seen.set(value, copy);
      for (const v of value) copy.add(clone(v));
      return copy;
    } else {
      const proto: unknown = Object.getPrototypeOf(value);
      if (Array.isArray(value)) result = [];
      else if (proto === null || proto === Object.prototype || managed(value))
        result = Object.create(Object.getPrototypeOf(value));
      else return value;
      work.push([value, result]);
    }
    seen.set(value, result);
    return result;
  }
  while (work.length) {
    const pair = work.pop();
    if (!pair) break;
    const [original, copy] = pair;
    for (const key of Reflect.ownKeys(original)) {
      const descriptor = Object.getOwnPropertyDescriptor(original, key);
      if (!descriptor) throw new Error("Object changed during copy");
      if ("value" in descriptor)
        descriptor.value =
          original === source && detached.has(key)
            ? detached.get(key)
            : clone(descriptor.value);
      Object.defineProperty(copy, key, descriptor);
    }
    if (!Object.isExtensible(original)) Object.preventExtensions(copy);
  }
  return target;
}
