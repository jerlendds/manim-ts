import { TexturePage } from "./texture-page.js";
import { VideoMobject } from "../mobject/types/video.js";
import { RasterImage, ImageMobject, TexturedSurface } from "../mobject/types/image.js";
import { type Vec3 } from "../utils/math.js";
import { expandSurface } from "./mesh.js";

/** Triangle-list vertices: clip4, point3+opacity, normal3+pad, uv2+pad2.
 * Captures own triangles, share immutable images, and retain no device handles. */
export interface TextureCommand {
  kind: "texture";
  clipPlanes?: Float32Array<ArrayBuffer>;
  triangles: Float32Array<ArrayBuffer>;
  image: RasterImage;
  stack?: { readonly page: TexturePage; readonly layer: number };
  dark_image?: RasterImage;
  surface: boolean;
  texture_filter: "nearest" | "linear";
  shading: Vec3;
  light: Vec3;
  camera: Vec3;
  depth_test: boolean;
}
export function validateTexture(
  cmd: TextureCommand,
  maxBytes: number,
  limit: number,
) {
  if (
    cmd.clipPlanes &&
    (cmd.clipPlanes.length !== 16 || !cmd.clipPlanes.every(Number.isFinite))
  )
    throw new RangeError("Malformed texture clip planes");
  const { triangles, image, dark_image, texture_filter, surface } = cmd;
  if (
    !(triangles instanceof Float32Array) ||
    triangles.length % 48 ||
    triangles.byteLength > maxBytes ||
    !triangles.every(Number.isFinite) ||
    (!surface && triangles.length !== 96)
  )
    throw new RangeError("Malformed textured triangles");
  if (
    typeof surface !== "boolean" ||
    typeof cmd.depth_test !== "boolean" ||
    (!surface && dark_image !== undefined)
  )
    throw new TypeError("Invalid texture material");
  if (cmd.stack) {
    const { page, layer } = cmd.stack;
    if (surface || !(page instanceof TexturePage) || page.at(layer) !== image)
      throw new TypeError("Inconsistent video texture page");
  }
  if (texture_filter !== "linear" && texture_filter !== "nearest")
    throw new TypeError("Invalid texture filter");
  for (const v of [cmd.light, cmd.camera, cmd.shading])
    if (v.length !== 3 || !v.every((x) => Number.isFinite(Math.fround(x))))
      throw new RangeError("Invalid texture uniforms");
  for (const src of dark_image === undefined ? [image] : [image, dark_image]) {
    if (!(src instanceof RasterImage))
      throw new TypeError("Expected RasterImage");
    if (src.width > limit || src.height > limit)
      throw new RangeError("Texture exceeds device limits");
  }
}

export function textureCommand(
  m: ImageMobject | TexturedSurface,
  clip: (p: Vec3) => readonly [number, number, number, number],
  camera: Vec3,
  light: Vec3,
  reserve: (count: number, stride?: number) => void,
): TextureCommand {
  let triangles: Float32Array<ArrayBuffer>;
  if (m instanceof TexturedSurface) {
    triangles = expandSurface(m, clip, camera, light, reserve, (i) =>
      m.get_uv(i),
    );
  } else {
    const points = m.get_points(),
      colors = m.get_rgba_array();
    if (points.length !== 4)
      throw new RangeError("Image quad needs four corners");
    reserve(6, 64);
    triangles = new Float32Array(6 * 16);
    for (const [j, index] of [0, 1, 2, 2, 1, 3].entries()) {
      const p = points[index],
        rgba = colors[index];
      if (!p || !rgba) throw new RangeError("Missing image record");
      triangles.set(clip(p), j * 16);
      triangles.set(p, j * 16 + 4);
      triangles[j * 16 + 7] = rgba[3];
      triangles.set(m.get_uv(index), j * 16 + 12);
    }
  }
  const clipPlanes = new Float32Array(16);
  m.clip_planes.forEach(([v, t], i) => clipPlanes.set([...v, t], 4 * i));
  const stack =
    m instanceof VideoMobject ? m.frames.snapshot(m.frame_index) : undefined;
  return {
    kind: "texture",
    stack,
    clipPlanes,
    triangles,
    image: stack ? stack.page.at(stack.layer) : m.image,
    dark_image: m instanceof TexturedSurface ? m.dark_image : undefined,
    surface: m instanceof TexturedSurface,
    texture_filter: m.texture_filter,
    depth_test: m.depth_test,
    light,
    camera,
    shading: m.shading,
  };
}
