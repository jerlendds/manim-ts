import { builtinShaders } from "../shaders/library.js";
import { StructuredArray } from "../utils/structured-array.js";
// manimlib/renderer/{uniform_block,shader_source}.py. Offsets below are in
// bytes unless explicitly converted to float indexes in generated WGSL.
export const FRAME_GROUP = 0,
  MOBJECT_GROUP = 1,
  RESOURCE_GROUP = 2;
export const DATA_BINDING = 0,
  SAMPLER_BINDING = 1,
  FIRST_TEXTURE_BINDING = 2;
export const COMMON_UNIFORMS = [
  ["is_fixed_in_frame", 1],
  ["shading", 3],
  ["clip_plane0", 4],
  ["clip_plane1", 4],
  ["clip_plane2", 4],
  ["clip_plane3", 4],
] as const;
const types = new Map<number, string>([
  [1, "f32"],
  [2, "vec2f"],
  [3, "vec3f"],
  [4, "vec4f"],
  [16, "mat4x4f"],
]);
export type UniformMember = readonly [
  name: string,
  size: number,
  count?: number,
];
export interface RecordLayout {
  readonly itemsize: number;
  readonly fields: readonly {
    readonly name: string;
    readonly offset: number;
  }[];
}
export interface UniformLayout extends RecordLayout {
  readonly fields: readonly {
    readonly name: string;
    readonly offset: number;
    readonly size: number;
    readonly count: number;
  }[];
}
function identifier(value: string) {
  if (!/^[a-zA-Z][a-zA-Z_0-9]*$/.test(value))
    throw new SyntaxError("Invalid shader identifier: " + value);
  return value;
}
export function uniform_block_dtype(
  ...members: UniformMember[]
): UniformLayout {
  const fields: UniformLayout["fields"][number][] = [];
  const names = new Set<string>();
  let floats = 0;
  function add(name: string, size: number, count = 1) {
    fields.push(Object.freeze({ name, size, count, offset: floats * 4 }));
    floats += size * count;
    if (floats > 16384) throw new RangeError("Uniform block exceeds 64 KiB");
  }
  function align(by: number) {
    const padding = (by - (floats % by)) % by;
    if (padding) add("_pad" + fields.length, padding);
  }
  for (const [name, size, count = 1] of members) {
    identifier(name);
    if (names.has(name)) throw new TypeError("Duplicate uniform: " + name);
    names.add(name);
    if (
      !types.has(size) ||
      !Number.isSafeInteger(count) ||
      count < 1 ||
      (count > 1 && size !== 4)
    )
      throw new RangeError("Invalid uniform dimensions for " + name);
    align(size <= 2 ? size : 4);
    add(name, size, count);
  }
  align(4);
  return Object.freeze({ itemsize: floats * 4, fields: Object.freeze(fields) });
}
// manimlib/renderer/gpu.py; a scalar can occupy the final lane after vec3f.
export const FRAME_UNIFORMS = [
  ["view", 16],
  ["frame_rescale_factors", 3],
  ["frame_scale", 1],
  ["camera_position", 3],
  ["pixel_size", 1],
  ["light_position", 3],
] as const;
export const FRAME_DTYPE = uniform_block_dtype(...FRAME_UNIFORMS);
export function uniform_block_code(dtype: UniformLayout) {
  return dtype.fields
    .filter((f) => !f.name.startsWith("_"))
    .map(({ name, size, count }) => {
      const type = types.get(size);
      if (!type) throw new TypeError("Unknown uniform type");
      return (
        "    " +
        identifier(name) +
        ": " +
        (count > 1 ? "array<" + type + ", " + count + ">" : type) +
        ","
      );
    })
    .join("\n");
}
export class Uniforms extends StructuredArray {
  constructor(dtype: UniformLayout) {
    super(dtype, 1);
  }
  override copy(): Uniforms {
    const result = new Uniforms(this.dtype);
    this.copy_into(result);
    return result;
  }
  component(name: string, index = 0) {
    const value = this.view(name)[index];
    if (value === undefined)
      throw new RangeError("Missing " + name + " component " + index);
    return value;
  }
  vector(name: string): readonly [number, number, number] {
    return [
      this.component(name),
      this.component(name, 1),
      this.component(name, 2),
    ];
  }
  private view(name: string) {
    const field = this.dtype.fields.find((f) => f.name === name);
    if (!field) throw new RangeError("Missing uniform: " + name);
    return this.array.subarray(
      field.offset / 4,
      field.offset / 4 + field.size * field.count,
    );
  }
  override get(name: string) {
    const value = this.view(name);
    return value.length === 1 ? this.component(name) : value;
  }
  apply(
    name: string,
    fn: (rows: readonly Float32Array[]) => readonly ArrayLike<number>[],
  ) {
    const result = fn([this.view(name)])[0];
    if (!result) throw new RangeError("Expected transformed uniform row");
    return this.set(name, result);
  }
}
export function data_layout_code(dtype: RecordLayout) {
  const { itemsize, fields } = dtype;
  if (!Number.isSafeInteger(itemsize) || itemsize < 0 || itemsize % 4)
    throw new RangeError("Expected a whole number of f32 records");
  const names = new Set<string>();
  const lines = ["const DATA_STRIDE: u32 = " + itemsize / 4 + "u;"];
  for (const { name, offset } of fields) {
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset >= itemsize ||
      offset % 4
    )
      throw new RangeError("Invalid record offset for " + name);
    if (names.has(name)) throw new RangeError("Duplicate field: " + name);
    names.add(name);
    lines.push(
      "const DATA_OFFSET_" + identifier(name) + ": u32 = " + offset / 4 + "u;",
    );
  }
  return lines.join("\n");
}
export const TEXTURE_KINDS = Object.freeze({
  "2d": ["texture_2d<f32>", "2d"],
  "2d-array": ["texture_2d_array<f32>", "2d-array"],
} as const);
export type TextureKind = keyof typeof TEXTURE_KINDS;
export function texture_binding_code(
  names: readonly string[],
  kinds: readonly TextureKind[] = [],
) {
  if (kinds.length && names.length !== kinds.length)
    throw new RangeError("Expected a kind for every texture");
  if (!names.length) return "";
  const seen = new Set(["image_sampler"]);
  const binding = (i: number) =>
    "@group(" + RESOURCE_GROUP + ") @binding(" + i + ") var ";
  const lines = [binding(SAMPLER_BINDING) + "image_sampler: sampler;"];
  names.forEach((name, i) => {
    const kind = kinds[i] ?? "2d";
    if (!Object.hasOwn(TEXTURE_KINDS, kind) || seen.has(name))
      throw new TypeError("Invalid texture binding: " + name);
    seen.add(name);
    lines.push(
      binding(FIRST_TEXTURE_BINDING + i) +
        identifier(name) +
        ": " +
        TEXTURE_KINDS[kind][0] +
        ";",
    );
  });
  return lines.join("\n");
}
// Caller-owned sources, never implicit disk or network access.
export type ShaderLibrary = ReadonlyMap<string, string>;
export function read_shader_file(
  filename: string,
  library: ShaderLibrary = builtinShaders,
): string | null {
  if (!filename || !library.has(filename)) return null;
  const stack = new Set<string>();
  let budget = 2 ** 20,
    remaining = 256;
  function load(name: string): string {
    if (
      !/^[\w.-]+(?:\/[\w.-]+)*\.wgsl$/.test(name) ||
      name.split("/").some((s) => s === "." || s === "..")
    )
      throw new TypeError("Invalid WGSL include: " + name);
    if (stack.has(name))
      throw new SyntaxError(
        "Cyclic WGSL inclusion: " + [...stack, name].join(" -> "),
      );
    const text = library.get(name);
    if (text === undefined) throw new Error("Missing WGSL include: " + name);
    budget -= text.length;
    if (stack.size >= 32 || --remaining < 0 || budget < 0)
      throw new RangeError("Shader expansion limit exceeded");
    stack.add(name);
    const expanded = text.replace(
      /^#INSERT (.+\.wgsl)\r?$/gm,
      (_, child: string) => load("inserts/" + child),
    );
    stack.delete(name);
    return expanded;
  }
  return load(filename);
}
export function get_shader_code(
  filename: string,
  data: RecordLayout,
  uniforms: UniformLayout,
  library: ShaderLibrary = builtinShaders,
  names: readonly string[] = [],
  kinds: readonly TextureKind[] = [],
) {
  const source = read_shader_file(filename, library);
  if (source === null) return null;
  const layout = data_layout_code(data),
    block = uniform_block_code(uniforms),
    textures = texture_binding_code(names, kinds);
  let budget = 2 ** 21 - source.length;
  return source.replace(
    /\/\/ (DATA_LAYOUT|MOBJECT_UNIFORMS|TEXTURES)/g,
    (_, slot: string) => {
      const inserted =
        slot === "DATA_LAYOUT"
          ? layout
          : slot === "MOBJECT_UNIFORMS"
            ? block
            : textures;
      budget -= inserted.length;
      if (budget < 0)
        throw new RangeError("Generated shader exceeds expansion budget");
      return inserted;
    },
  );
}
