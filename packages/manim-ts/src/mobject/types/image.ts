import {
  imageSource,
  type TextureSource,
} from "../../renderer/texture-source.js";
import { record_dtype, StructuredArray } from "../../utils/structured-array.js";
import { parseOBJ } from "../../utils/obj.js";
import {
  COMMON_UNIFORMS,
  uniform_block_dtype,
  type Uniforms,
} from "../../renderer/shader-source.js";
// Adapted from manimlib/mobject/types/{image_mobject,surface}.py.
// Decode files outside the semantic layer. No DOM, file handles or GPU state.
import { Mobject, Group, type Style } from "../mobject.js";
import { Surface, type SurfaceOptions } from "./surface.js";
import { UL, DR, interpolate, type Vec3 } from "../../utils/math.js";

type UV = readonly [number, number];
type Opacity = number | readonly number[];
export type TextureFilter = "nearest" | "linear";

/** Top-first tightly packed straight RGBA8. Both boundaries are copies, including
 * when the caller supplies a Node Buffer (whose slice would alias input). */
export class RasterImage {
  readonly #pixels: Uint8Array<ArrayBuffer>;
  constructor(
    readonly width: number,
    readonly height: number,
    pixels: Uint8Array,
  ) {
    if (!(pixels instanceof Uint8Array))
      throw new TypeError("Expected RGBA8 bytes");
    if (
      ![width, height].every((n) => Number.isSafeInteger(n) && n > 0) ||
      width * height * 4 !== pixels.length
    )
      throw new RangeError("Invalid RGBA8 dimensions or length");
    this.#pixels = new Uint8Array(pixels);
    Object.freeze(this);
  }
  pixels() {
    return this.#pixels.slice();
  }
  rgb(x: number, y: number): Vec3 {
    // PIL getpixel accepts Python negative indices.
    if (x < 0) x += this.width;
    if (y < 0) y += this.height;
    if (
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      x < 0 ||
      x >= this.width ||
      y < 0 ||
      y >= this.height
    )
      throw new RangeError("Pixel outside raster");
    const index = 4 * (y * this.width + x);
    const [r, g, b] = this.#pixels.subarray(index, index + 3);
    if (r === undefined || g === undefined || b === undefined)
      throw new RangeError("Missing pixel");
    return [r / 255, g / 255, b / 255];
  }
}
function checkImage(image: RasterImage) {
  if (!(image instanceof RasterImage))
    throw new TypeError("Expected decoded RasterImage");
  return image;
}
function get<T>(array: readonly T[], i: number) {
  const v = array[i];
  if (v === undefined) throw new RangeError("Missing texture record");
  return v;
}
function unit(i: number, n: number) {
  return n === 1 ? 0 : i / (n - 1);
}
function opacityRecords(m: Mobject, opacity: Opacity) {
  const values = typeof opacity === "number" ? [opacity] : opacity;
  if (!values.length || values.some((x) => !Number.isFinite(Math.fround(x))))
    throw new RangeError("Expected finite opacity samples");
  return m.get_rgba_array().map(([r, g, b], i) => {
    const t = unit(i, m.get_num_points()) * (values.length - 1);
    const a = interpolate(
      get(values, Math.floor(t)),
      get(values, Math.ceil(t)),
      t % 1,
    );
    return [r, g, b, Math.fround(a)] as const;
  });
}
const corners = [
  [0, 0],
  [0, 1],
  [1, 0],
  [1, 1],
] as const;
export interface ImageOptions extends Style {
  height?: number;
  texture_filter?: TextureFilter;
}
const imageLayout = record_dtype(
  ["point", 3],
  ["im_coords", 2],
  ["opacity", 1],
);
function readTextureRows(data: StructuredArray) {
  if (!data.has_layout(imageLayout))
    throw new TypeError("Image data layout mismatch");
  return Array.from({ length: data.length }, (_, i) => {
    return uv([data.read(i, "im_coords", 0), data.read(i, "im_coords", 1)]);
  });
}
export class ImageMobject extends Mobject {
  override readonly shader_file: string = "image.wgsl";
  override readonly verts_per_record: number = 6;
  override get textures(): ReadonlyMap<string, TextureSource> {
    return new Map([["Texture", imageSource(this.image)]]);
  }
  protected static override readonly initialization: "image" | "manual" =
    "image";
  protected override get rgba_attribute() {
    return null;
  }
  private raster: RasterImage;
  private coords: readonly UV[] = corners;
  readonly height: number;
  constructor(
    image: RasterImage,
    { height = 4, texture_filter = "linear", ...style }: ImageOptions = {},
  ) {
    super(style);
    this.height = height;
    this.raster =
      new.target.initialization === "image"
        ? this.init_texture(image)
        : checkImage(image);
    this.set_texture_filter(texture_filter, false);
    if (new.target.initialization === "image") this.initialize_mobject();
  }
  init_texture(image: RasterImage) {
    return checkImage(image);
  }
  override init_data() {
    this.coords = corners;
    this.set_points([
      [-1, 1, 0],
      [-1, -1, 0],
      [1, 1, 0],
      [1, -1, 0],
    ]);
    this.set_opacity(this.opacity);
  }
  override init_points() {
    const [width, sourceHeight] = this.get_source_size();
    const height = this.height;
    const x = (Math.fround(width / sourceHeight) * height) / 2,
      y = height / 2;
    if (![x, y].every((n) => Number.isFinite(Math.fround(n))))
      throw new RangeError("Invalid image size");
    this.set_points([
      [-x, y, 0],
      [-x, -y, 0],
      [x, y, 0],
      [x, -y, 0],
    ]);
  }
  get image() {
    return this.raster;
  }
  override get data_dtype() {
    return imageLayout;
  }
  override get_data() {
    const data = super.get_data();
    for (let i = 0; i < data.length; i++)
      data.row(i, "im_coords").set(this.get_uv(i));
    return data;
  }
  override set_data(data: StructuredArray) {
    const coords = readTextureRows(data);
    super.set_data(data);
    this.coords = coords;
    return this;
  }
  get_uv(i: number): UV {
    return [...get(this.coords, i)];
  }
  get_source_size(): UV {
    return [this.image.width, this.image.height];
  }
  override set_opacity(opacity: Opacity, _recurse = true) {
    this.colors = opacityRecords(this, opacity);
    return this;
  }
  // Upstream does not tint a raster or change opacity via set_color.
  override set_color(_color: string, _opacity?: number, _recurse = true) {
    return this;
  }
  point_to_rgb(p: Vec3) {
    const [x0, y0] = this.get_corner(UL),
      [x1, y1] = this.get_corner(DR);
    const u = (p[0] - x0) / (x1 - x0),
      v = (p[1] - y0) / (y1 - y0);
    // Keep the pin's asymmetric guard, then truncate toward zero like Python int.
    if (!(u >= 0 && u <= 1) && v >= 0 && v <= 1)
      throw new RangeError("Cannot sample color from outside an image");
    return this.image.rgb(
      Math.trunc((this.image.width - 1) * u),
      Math.trunc((this.image.height - 1) * v),
    );
  }
  protected override same_interpolation_data(other: Mobject): boolean {
    return (
      other instanceof ImageMobject &&
      super.same_interpolation_data(other) &&
      this.coords.length === other.coords.length &&
      this.coords.every(
        ([x, y], i) => x === other.coords[i]?.[0] && y === other.coords[i]?.[1],
      )
    );
  }
  override interpolate(
    a: Mobject,
    b: Mobject,
    t: number,
    path_func?: import("../../utils/math.js").PathFunction,
  ) {
    if (
      a instanceof ImageMobject &&
      b instanceof ImageMobject &&
      !this.skip_data_interpolation
    )
      this.coords = a.coords.map((p, i) => uv(mix(p, get(b.coords, i), t)));
    return super.interpolate(a, b, t, path_func);
  }
  protected override copy_data(other: Mobject) {
    if (!(other instanceof ImageMobject))
      throw new TypeError("Expected ImageMobject");
    super.copy_data(other);
    this.raster = other.raster;
    this.coords = other.coords;
  }
}
export type TexturedSurfaceOptions = Omit<
  SurfaceOptions,
  "shading" | "resolution"
> & { texture_filter?: TextureFilter };
function uv([x, y]: UV): UV {
  if (![x, y].every((n) => Number.isFinite(Math.fround(n))))
    throw new RangeError("Invalid UV coordinates");
  return [Math.fround(x), Math.fround(y)];
}
function mix(a: UV, b: UV, t: number): UV {
  return [interpolate(a[0], b[0], t), interpolate(a[1], b[1], t)];
}
export interface IndexedGeometry {
  vertices: readonly Vec3[];
  faces: readonly (readonly [number, number, number])[];
  uv: readonly UV[];
}
class TriangleSource extends Surface {
  readonly indices: number[];
  readonly coords: UV[];
  constructor(geometry: IndexedGeometry) {
    super({ resolution: [1, 1] });
    if (
      geometry.faces.length > 333333 ||
      geometry.faces.some((f) => f.length !== 3)
    )
      throw new RangeError("Expected at most 333333 triangular faces");
    this.indices = geometry.faces.flat();
    if (!this.indices.every((i) => Number.isSafeInteger(i) && i >= 0))
      throw new RangeError("Invalid mesh indices");
    this.set_resolution([0, 0]);
    this.set_points(this.indices.map((i) => get(geometry.vertices, i)));
    this.coords = this.indices.map((i) => {
      const [u, v] = get(geometry.uv, i);
      return uv([u, 1 - v]);
    });
  }
}
const texturedLayout = uniform_block_dtype(
  ...COMMON_UNIFORMS,
  ["resolution", 2],
  ["num_textures", 1],
);
export class TexturedSurface extends Surface {
  override readonly shader_file: string = "textured_surface.wgsl";
  override get textures(): ReadonlyMap<string, TextureSource> {
    return new Map([
      ["LightTexture", imageSource(this.image)],
      ["DarkTexture", imageSource(this.dark_image ?? this.image)],
    ]);
  }
  protected static override readonly initialization = "manual" as const;
  protected override get uniform_layout() {
    return texturedLayout;
  }
  override get_uniforms() {
    return super.get_uniforms().set("num_textures", this.num_textures);
  }
  override set_uniforms(block: Uniforms) {
    if (
      block.has("num_textures") &&
      block.component("num_textures") !== this.num_textures
    )
      throw new RangeError("num_textures must match supplied images");
    return super.set_uniforms(block);
  }

  protected override get rgba_attribute() {
    return null;
  }
  private source: RasterImage;
  private dark?: RasterImage;
  // All updates replace the entire array. Copies may safely share prior storage.
  private coords: readonly UV[] = [];
  constructor(
    readonly uv_surface: Surface,
    image: RasterImage,
    dark_image?: RasterImage,
    { texture_filter = "linear", ...options }: TexturedSurfaceOptions = {},
  ) {
    if (
      !(uv_surface instanceof Surface) ||
      (!uv_surface.has_grid() && !(uv_surface instanceof TriangleSource))
    )
      throw new TypeError("Expected a gridded Surface");
    if ("shading" in options || "resolution" in options)
      throw new TypeError(
        "TexturedSurface takes shading and resolution from source",
      );
    super(
      {
        ...options,
        shading: uv_surface.shading,
        resolution:
          uv_surface instanceof TriangleSource ? [1, 1] : uv_surface.resolution,
      },
      (u, v) => uv_surface.uv_func(u, v),
    );
    this.source = checkImage(image);
    this.dark = dark_image === undefined ? undefined : checkImage(dark_image);
    this.set_texture_filter(texture_filter, false);
    this.initialize_mobject();
  }
  override init_points() {
    this.set_resolution(this.uv_surface.get_resolution());
    this.set_points(this.uv_surface.get_points());
    this.set_opacity(this.uv_surface.get_opacities());
    if (this.uv_surface instanceof TriangleSource)
      this.coords = this.uv_surface.coords;
    else this.set_image_coords_by_uv_func((u, v) => [u, v]);
  }
  get image() {
    return this.source;
  }
  get dark_image() {
    return this.dark;
  }
  get num_textures() {
    return this.dark ? 2 : 1;
  }
  override get data_dtype() {
    return imageLayout;
  }
  override get_data() {
    const data = super.get_data();
    for (let i = 0; i < data.length; i++)
      data.row(i, "im_coords").set(this.get_uv(i));
    return data;
  }
  override set_data(data: StructuredArray) {
    const coords = readTextureRows(data);
    super.set_data(data);
    this.coords = coords;
    return this;
  }
  get_uv(i: number): UV {
    return [...get(this.coords, i)];
  }
  set_image_coords_by_uv_func(fn: (u: number, v: number) => UV) {
    const [rows, cols] = this.uv_surface.get_resolution();
    if (rows * cols !== this.get_num_points())
      throw new RangeError("Source grid shape differs");
    this.coords = Array.from({ length: rows * cols }, (_, i) =>
      uv(fn(unit(Math.floor(i / cols), rows), 1 - unit(i % cols, cols))),
    );
    return this;
  }
  override set_opacity(opacity: Opacity, _recurse = true) {
    this.colors = opacityRecords(this, opacity);
    return this;
  }
  override set_color(
    _color: string | null,
    opacity?: Opacity,
    _recurse = true,
  ) {
    if (opacity !== undefined) this.set_opacity(opacity);
    return this;
  }
  protected override copy_data(other: Mobject) {
    if (!(other instanceof TexturedSurface))
      throw new TypeError("Expected TexturedSurface");
    super.copy_data(other);
    this.coords = other.coords;
    this.source = other.source;
    this.dark = other.dark;
  }
  protected override same_interpolation_data(other: Mobject): boolean {
    return (
      other instanceof TexturedSurface &&
      super.same_interpolation_data(other) &&
      this.coords.length === other.coords.length &&
      this.coords.every(
        ([u, v], i) => u === other.coords[i]?.[0] && v === other.coords[i]?.[1],
      )
    );
  }
  override interpolate(
    a: Mobject,
    b: Mobject,
    t: number,
    path_func?: import("../../utils/math.js").PathFunction,
  ) {
    if (!(a instanceof TexturedSurface && b instanceof TexturedSurface))
      throw new TypeError("Expected textured endpoints");
    const coords = this.skip_data_interpolation
      ? this.coords
      : a.coords.map((p, i) => uv(mix(p, get(b.coords, i), t)));
    super.interpolate(a, b, t, path_func);
    this.coords = coords;
    return this;
  }
  override resample(size: UV) {
    const [nu, nv] = this.get_resolution();
    if (nu * nv !== this.coords.length)
      throw new RangeError("Invalid texture grid");
    super.resample(size);
    const [rows, cols] = size;
    this.coords = Array.from({ length: rows * cols }, (_, i) => {
      const u = unit(Math.floor(i / cols), rows) * (nu - 1),
        v = unit(i % cols, cols) * (nv - 1);
      const row = (j: number) =>
        mix(
          get(this.coords, Math.floor(u) * nv + j),
          get(this.coords, Math.ceil(u) * nv + j),
          u % 1,
        );
      return uv(mix(row(Math.floor(v)), row(Math.ceil(v)), v % 1));
    });
    return this;
  }
  override pointwise_become_partial(
    source: Surface,
    a: number,
    b: number,
    axis = this.preferred_creation_axis,
  ) {
    if (!(source instanceof TexturedSurface))
      throw new TypeError("Expected TexturedSurface");
    super.pointwise_become_partial(source, a, b, axis);
    this.coords = source.coords;
    // Pinned surface.py references an unbound im_coords *after* these mutations.
    if (!(a <= 0 && b >= 1))
      throw new ReferenceError("name 'im_coords' is not defined");
    return this;
  }
}

export class TexturedGeometry extends TexturedSurface {
  readonly vertex_indices: readonly number[];
  override readonly verts_per_record = 1;
  constructor(
    readonly geometry: IndexedGeometry,
    texture: RasterImage,
    options: TexturedSurfaceOptions = {},
  ) {
    const source = new TriangleSource(geometry);
    super(source, texture, undefined, options);
    this.vertex_indices = Object.freeze(source.indices);
  }
}
export interface ModelPart {
  geometry: IndexedGeometry;
  texture: RasterImage;
}
export class ThreeDModel extends Group {
  constructor(parts: readonly ModelPart[], height = 3) {
    if (!parts.length)
      throw new RangeError("Expected at least one textured mesh");
    super(
      ...parts.map(
        ({ geometry, texture }) => new TexturedGeometry(geometry, texture),
      ),
    );
    this.apply_depth_test().set_height(height).center();
  }
  // No file resolution in the semantic layer. Only names explicitly supplied
  // in the texture map can be used, including when the OBJ names an mtllib.
  static get_textures_from_mtl(source: string) {
    const textures = new Map<string, string | null>();
    let current: string | undefined;
    for (const raw of source.split(/\r?\n/)) {
      const line = raw.replace(/#.*/, "").trim();
      if (/^newmtl\s/.test(line)) {
        current = line.slice(6).trim();
        textures.set(current, null);
      } else if (/^map_Kd\s/.test(line)) {
        if (!current) throw new SyntaxError("Texture before material");
        const name = line.slice(6).trim();
        if (name.startsWith("-"))
          throw new SyntaxError("MTL map options unsupported");
        textures.set(current, name);
      }
    }
    return textures;
  }
  static from_obj(
    source: string,
    defaultTexture: RasterImage,
    textures: ReadonlyMap<string, RasterImage> = new Map(),
    height = 3,
  ) {
    return new this(
      parseOBJ(source).parts.map(({ name, geometry }) => ({
        geometry,
        texture: textures.get(name) ?? defaultTexture,
      })),
      height,
    );
  }
}

export function invert_image(image: RasterImage) {
  return new RasterImage(
    image.width,
    image.height,
    image.pixels().map((channel) => 255 - channel),
  );
}
