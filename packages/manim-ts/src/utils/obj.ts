// Wavefront geometry boundary for manimlib/mobject/types/surface.py.
// No path access: callers decide how (or whether) to resolve the libraries.
import { nearestEven } from "./rounding.js";
import type { Vec3 } from "./math.js";
import type { IndexedGeometry } from "../mobject/types/image.js";

type UV = readonly [number, number];
type Face = [number, number, number];
interface Part {
  vertices: Vec3[];
  uv: UV[];
  positionIds: number[];
  normals: (Vec3 | undefined)[];
  indices: Map<string, number>;
  faces: Face[];
  // trimesh batches the second halves only for uniform quad input.
  second: Face[];
  uniformQuads: boolean;
  columns?: number;
}

function index(token: string | undefined, size: number) {
  if (!token || !/^[+-]?\d+$/.test(token))
    throw new SyntaxError("Expected OBJ index");
  const n = Number(token),
    i = n < 0 ? size + n : n - 1;
  if (!Number.isSafeInteger(i) || i < 0 || i >= size)
    throw new SyntaxError("Invalid OBJ index");
  return i;
}
function num(t: string | undefined) {
  if (
    !t ||
    !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(t) ||
    !Number.isFinite(Number(t))
  )
    throw new SyntaxError("Invalid OBJ component");
  return Number(t);
}
function at<T>(items: ArrayLike<T>, slot: number) {
  const item = items[slot];
  if (item === undefined) throw new SyntaxError("Missing OBJ record");
  return item;
}

function triangulate(part: Part, polygon: number[], columns: number) {
  part.columns ??= columns;
  if (polygon.length !== 4 || columns !== part.columns)
    part.uniformQuads = false;
  const a = at(polygon, 0),
    b = at(polygon, 1),
    c = at(polygon, 2);
  part.faces.push([a, b, c]);
  if (polygon.length === 4) {
    const other: Face = [c, at(polygon, 3), a];
    if (part.uniformQuads) part.second.push(other);
    else part.faces.push(other);
  } else {
    // Fan, deliberately not an ear clipper: concave faces can overlap.
    for (let i = 3; i < polygon.length; i++)
      part.faces.push([a, at(polygon, i - 1), at(polygon, i)]);
  }
}
function orderedFaces({ faces, second, uniformQuads }: Part) {
  if (!second.length) return faces;
  if (uniformQuads) return faces.concat(second);
  // A later mixed face switches the *entire* part to the fallback parser.
  const ordered: Face[] = [];
  for (let i = 0; i < faces.length; i++) {
    ordered.push(at(faces, i));
    if (i < second.length) ordered.push(at(second, i));
  }
  return ordered;
}

function componentKey(value: number, scale: number) {
  const rounded = nearestEven(value * scale);
  if (rounded < -(2 ** 63) || rounded >= 2 ** 63)
    throw new RangeError("OBJ attribute exceeds trimesh int64 merge range");
  return rounded;
}

// trimesh 5.2.4: texture.unmerge_faces sorts by source vertex, then
// grouping.merge_vertices keeps the first row of each quantized group.
// Round only the comparison keys; retained scene coordinates stay exact.
function geometry(part: Part): IndexedGeometry {
  const vertices: Vec3[] = [],
    uv: UV[] = [];
  const order = Uint32Array.from(part.positionIds, (_, i) => i);
  order.sort((a, b) => at(part.positionIds, a) - at(part.positionIds, b));
  const inverse = new Uint32Array(order.length);
  const slots = part.indices;
  slots.clear();
  for (const i of order) {
    const v = at(part.vertices, i),
      texture = at(part.uv, i),
      normal = part.normals[i];
    const key =
      v.map((x) => componentKey(x, 1e8)).join(",") +
      "/" +
      texture.map((x) => componentKey(x, 1e4)).join(",") +
      (normal ? "/" + normal.map((x) => componentKey(x, 1e2)).join(",") : "");
    let slot = slots.get(key);
    if (slot === undefined) {
      slot = vertices.length;
      vertices.push(v);
      uv.push(texture);
      slots.set(key, slot);
    }
    inverse[i] = slot;
  }
  slots.clear();
  const faces = orderedFaces(part);
  for (const face of faces) {
    face[0] = at(inverse, face[0]);
    face[1] = at(inverse, face[1]);
    face[2] = at(inverse, face[2]);
  }
  return { vertices, uv, faces };
}

export function parseOBJ(source: string) {
  if (source.length > 32 * 1024 * 1024)
    throw new RangeError("OBJ exceeds 32 MiB");
  const positions: Vec3[] = [],
    uvs: UV[] = [],
    materials: ({ library: string } | { use: string } | { implicit: true })[] =
      [];
  const parts = new Map<string, Part>();
  let material = "",
    total = 0,
    normals: Vec3[] = [];
  for (const raw of source.replace(/\\\r?\n/g, " ").split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) continue;
    if (line.length > 8 * 1024 * 1024)
      throw new RangeError("OBJ line exceeds 8 MiB");
    const [kind, ...args] = line.split(/\s+/);
    if (kind === "v" || kind === "vn") {
      if (args.length !== 3) throw new SyntaxError("Expected XYZ components");
      const xyz: Vec3 = [num(args[0]), num(args[1]), num(args[2])];
      if (kind === "v") positions.push(xyz);
      else normals.push(xyz);
    } else if (kind === "vt") {
      if (args.length !== 2 && args.length !== 3)
        throw new SyntaxError("Expected UV coordinates");
      if (args.length === 3) num(args[2]);
      uvs.push([num(args[0]), num(args[1])]);
    } else if (kind === "usemtl" || kind === "usemat" || kind === "mtllib") {
      if (!args.length)
        throw new SyntaxError("Missing material or library name");
      if (materials.length >= 333333)
        throw new RangeError("Material directive budget exceeded");
      if (kind === "mtllib") materials.push({ library: args.join(" ") });
      else {
        material = args.join(" ");
        materials.push({ use: material });
      }
    } else if (kind === "f") {
      if (args.length < 3)
        throw new SyntaxError("Expected at least three face corners");
      total += args.length - 2;
      if (total > 333333) throw new RangeError("Mesh face budget exceeded");
      if (!material && !parts.has("")) materials.push({ implicit: true });
      const part: Part = parts.get(material) ?? {
        vertices: [],
        positionIds: [],
        normals: [],
        uv: [],
        faces: [],
        second: [],
        indices: new Map(),
        uniformQuads: true,
      };
      parts.set(material, part);
      let columns = 0;
      const polygon = args.map((token) => {
        const fields = token.split("/");
        if (fields.length > 3 || !fields[1])
          throw new SyntaxError("Expected textured OBJ corner v/vt[/vn]");
        columns += fields.length;
        const i = index(fields[0], positions.length),
          j = index(fields[1], uvs.length);
        const normal =
          fields.length === 3 ? index(fields[2], normals.length) : -1;
        const key = i + "/" + j + "/" + normal;
        const previous = part.indices.get(key);
        if (previous !== undefined) return previous;
        const slot = part.vertices.length;
        part.indices.set(key, slot);
        part.positionIds.push(i);
        part.normals.push(normal < 0 ? undefined : at(normals, normal));
        part.vertices.push(at(positions, i));
        part.uv.push(at(uvs, j));
        return slot;
      });
      triangulate(part, polygon, columns);
    } else if (!["s", "g", "o"].includes(kind ?? ""))
      throw new SyntaxError("Unsupported OBJ command: " + kind);
  }
  return {
    materials,
    parts: Array.from(parts, ([name, part]) => ({
      name,
      geometry: geometry(part),
    })),
  };
}
