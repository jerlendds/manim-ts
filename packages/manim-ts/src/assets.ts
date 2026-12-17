// Explicit Node-only filesystem boundary. Paths passed to these functions
// are local, caller-authorized resources. No implicit URL retrieval.
import { spawn } from "node:child_process";
import { realpath, mkdir, stat, readFile, writeFile } from "node:fs/promises";
import {
  dirname,
  sep,
  resolve,
  isAbsolute,
  join,
  relative,
  extname,
  basename,
} from "node:path";
import { homedir, tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { defaults } from "./defaults.js";
import { SVGMobject, type SVGOptions } from "./mobject/svg/svg.js";
import { vmobject_to_svg } from "./utils/svg-export.js";
import type { VMobject } from "./mobject/types/vector.js";
type Directories = ReturnType<typeof defaults>["directories"];
export function hash_string(value: string, n_bytes = 16) {
  return createHash("sha256").update(value).digest("hex").slice(0, n_bytes);
}
export function get_directories(config: Directories = defaults().directories) {
  const sub = config.subdirs;
  const path = (value: string) =>
    isAbsolute(value) ? value : join(config.base, value);
  const cache = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return {
    output: path(sub.output),
    downloads: sub.downloads
      ? path(sub.downloads)
      : join(cache, "manim_downloads"),
    cache: config.cache || join(cache, "manim"),
    raster_images: path(sub.raster_images),
    vector_images: path(sub.vector_images),
    three_d_models: path(sub.three_d_models),
    sounds: path(sub.sounds),
    data: path(sub.data),
    latex_cache: path(sub.latex_cache),
    temporary_storage: tmpdir(),
  };
}
type Paths = ReturnType<typeof get_directories>;
export const get_shader_dir = () =>
  resolve(import.meta.dirname, "../assets/shaders");
export const get_cache_dir = (dirs = get_directories()) => dirs.cache;
export const get_temp_dir = (dirs = get_directories()) =>
  dirs.temporary_storage;
export const get_downloads_dir = (dirs = get_directories()) => dirs.downloads;
export const get_raster_image_dir = (dirs = get_directories()) =>
  dirs.raster_images;
export const get_vector_image_dir = (dirs = get_directories()) =>
  dirs.vector_images;
export const get_three_d_model_dir = (dirs = get_directories()) =>
  dirs.three_d_models;
export const get_sound_dir = (dirs = get_directories()) => dirs.sounds;
export async function guarantee_existence(path: string) {
  const full = resolve(path);
  await mkdir(full, { recursive: true });
  return full;
}
export const get_output_dir = (dirs = get_directories()) =>
  guarantee_existence(dirs.output);
export function mirror_output_path(
  output: string,
  module: string,
  prefix: string,
) {
  const file = resolve(module),
    inside = relative(resolve(prefix), file);
  const name =
    inside.startsWith("..") || isAbsolute(inside)
      ? basename(file)
      : inside.replace(/^_+/, "");
  const stem = extname(name) ? name.slice(0, -extname(name).length) : name;
  if (isAbsolute(stem) || stem.split(/[\\/]/).includes(".."))
    throw new Error("Invalid mirrored path");
  return join(output, stem);
}
export async function find_file(
  name: string,
  directories: readonly string[] = [],
  extensions: readonly string[] = [],
) {
  if (/^[a-z]+:\/\//i.test(name))
    throw new TypeError("Remote files require a host download adapter");
  async function exists(path: string) {
    try {
      return (await stat(path)).isFile();
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        (error.code === "ENOENT" || error.code === "ENOTDIR")
      )
        return false;
      throw error;
    }
  }
  if (await exists(name)) return name;
  for (const dir of directories.length ? directories : [""])
    for (const suffix of extensions.length ? extensions : [""]) {
      const candidate = isAbsolute(name)
        ? name + suffix
        : join(dir, name + suffix);
      if (await exists(candidate)) return candidate;
    }
  throw new Error(name + " not Found");
}
export const get_full_vector_image_path = (
  name: string,
  dirs = get_directories(),
) => find_file(name, [dirs.vector_images], [".svg", ".xdv", ""]);
export const get_full_raster_image_path = (
  name: string,
  dirs = get_directories(),
) =>
  find_file(name, [dirs.raster_images], [".jpg", ".jpeg", ".png", ".gif", ""]);
export const get_full_video_path = (name: string, dirs = get_directories()) =>
  find_file(
    name,
    [dirs.raster_images],
    [".mp4", ".mov", ".webm", ".gif", ".mkv", ".avi", ""],
  );
export const get_full_three_d_model_path = (
  name: string,
  dirs = get_directories(),
) => find_file(name, [dirs.three_d_models], [".obj", ""]);
export const get_full_sound_file_path = (
  name: string,
  dirs = get_directories(),
) => find_file(name, [dirs.sounds], [".wav", ".mp3", ""]);
/** Resolve once playback has started, without blocking the scene on playback. */
export async function play_sound(name: string, dirs = get_directories()) {
  const path = resolve(await get_full_sound_file_path(name, dirs));
  const windows = process.platform === "win32";
  const player = windows
    ? "powershell"
    : process.platform === "darwin"
      ? "afplay"
      : "aplay";
  const args = windows
    ? [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "(New-Object System.Media.SoundPlayer $env:MANIM_SOUND).PlaySync()",
      ]
    : [path];
  await new Promise<void>((done, fail) => {
    const child = spawn(player, args, {
      stdio: "ignore",
      windowsHide: true,
      env: windows ? { ...process.env, MANIM_SOUND: path } : process.env,
    });
    child.once("error", fail);
    child.once("spawn", () => {
      child.unref();
      done();
    });
  });
}
export async function readSVG(
  name: string,
  options: Omit<SVGOptions, "svg_string"> = {},
  dirs?: Paths,
  signal?: AbortSignal,
) {
  const path = await get_full_vector_image_path(name, dirs);
  if (extname(path) === ".xdv")
    throw new Error("Convert XDV to SVG before loading");
  if ((await stat(path)).size > 4194304)
    throw new RangeError("SVG exceeds 4 MiB");
  return new SVGMobject({
    ...options,
    svg_string: await readFile(path, { signal, encoding: "utf8" }),
  });
}
export async function writeSVG(
  m: VMobject,
  path: string,
  width = 1920,
  height = 1080,
) {
  const source = vmobject_to_svg(m, width, height);
  await writeFile(path, source, { flag: "wx" });
  return source;
}

import { parseOBJ } from "./utils/obj.js";
import {
  ThreeDModel,
  RasterImage,
  type ModelPart,
} from "./mobject/types/image.js";
import { decodePNG } from "./utils/png.js";
import { readRasterFile } from "./utils/decode.js";

export async function readRasterImage(
  name: string,
  dirs?: Paths,
  signal?: AbortSignal,
) {
  const path = await get_full_raster_image_path(name, dirs);
  return (await readRasterFile(path, signal)).image;
}

export async function readPNG(
  name: string,
  dirs?: Paths,
  signal?: AbortSignal,
) {
  const path = await find_file(
    name,
    [(dirs ?? get_directories()).raster_images],
    [".png", ""],
  );
  if ((await stat(path)).size > 64 * 1024 * 1024)
    throw new RangeError("PNG exceeds 64 MiB");
  return decodePNG(await readFile(path, { signal }), signal);
}
export async function readOBJ(
  name: string,
  defaultTexture: RasterImage,
  textures: ReadonlyMap<string, RasterImage> = new Map(),
  height = 3,
  dirs?: Paths,
  signal?: AbortSignal,
) {
  const path = await get_full_three_d_model_path(name, dirs);
  if ((await stat(path)).size > 32 * 1024 * 1024)
    throw new RangeError("OBJ exceeds 32 MiB");
  return ThreeDModel.from_obj(
    await readFile(path, { signal, encoding: "utf8" }),
    defaultTexture,
    textures,
    height,
  );
}
export * from "./utils/cache.js";

/** Local equivalent of ThreeDModel(path, height), distinct from readOBJ's
 * explicit texture map. Only use with a stable, caller-controlled directory. */
export async function readThreeDModel(
  name: string,
  height = 3,
  dirs?: Paths,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const file = await realpath(await get_full_three_d_model_path(name, dirs));
  const root = dirname(file);
  function checkPath(path: string) {
    const rel = relative(root, path);
    if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep))
      throw new RangeError("Model dependency outside model directory");
    return path;
  }
  async function dependency(base: string, resource: string) {
    signal?.throwIfAborted();
    if (
      !resource ||
      isAbsolute(resource) ||
      /^[a-z]+:/i.test(resource) ||
      resource.includes("\0")
    )
      throw new TypeError("Expected local relative model resource");
    return checkPath(await realpath(checkPath(resolve(base, resource))));
  }
  let remaining = 128 * 1024 * 1024;
  async function bytes(path: string, max: number) {
    signal?.throwIfAborted();
    const info = await stat(path);
    if (!info.isFile() || info.size > Math.min(max, remaining))
      throw new RangeError("Invalid or oversized model resource");
    const data = await readFile(path, { signal });
    if (data.length > Math.min(max, remaining))
      throw new RangeError("Model input budget exceeded");
    remaining -= data.length;
    return data;
  }
  const { parts, materials } = parseOBJ(
    (await bytes(file, 32 * 1024 * 1024)).toString("utf8"),
  );
  const textures = new Map<string, { base: string; name: string } | null>();
  let libraries = 0;
  for (const event of materials) {
    if ("implicit" in event) textures.set("default" + textures.size, null);
    else if ("use" in event) {
      if (!textures.has(event.use))
        throw new SyntaxError("Unknown OBJ material: " + event.use);
    } else {
      if (++libraries > 128)
        throw new RangeError("Too many material libraries");
      const path = await dependency(root, event.library);
      const library = ThreeDModel.get_textures_from_mtl(
        (await bytes(path, 4 * 1024 * 1024)).toString("utf8"),
      );
      for (const [key, resource] of library) {
        textures.set(
          key,
          resource ? { base: dirname(path), name: resource } : null,
        );
      }
    }
  }
  const cache = new Map<string, RasterImage>();
  let decoded = 0;
  async function load(path: string) {
    const existing = cache.get(path);
    if (existing) return existing;
    if (cache.size >= 256) throw new RangeError("Too many model textures");
    const { image, size } = await readRasterFile(path, signal, remaining);
    remaining -= size;
    decoded += image.width * image.height * 4;
    if (decoded > 256 * 1024 * 1024)
      throw new RangeError("Decoded model textures exceed 256 MiB");
    cache.set(path, image);
    return image;
  }
  async function fallback() {
    let path: string;
    try {
      path = await dependency(root, "texture.png");
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ))
        throw error;
      path = await get_full_raster_image_path("White.png", dirs);
    }
    return load(path);
  }
  // The single-mesh branch ignores map_Kd. Scene geometry is popped from
  // grouped face chunks in reverse, then zipped with MTL insertion order.
  const records: ModelPart[] = [];
  const maps = textures.values();
  let defaultImage: RasterImage | undefined;
  for (const { geometry } of parts.reverse()) {
    const next = maps.next();
    if (parts.length > 1 && next.done) break;
    const resource = parts.length > 1 ? next.value : null;
    const texture = resource
      ? await load(await dependency(resource.base, resource.name))
      : (defaultImage ??= await fallback());
    records.push({ geometry, texture });
  }
  return new ThreeDModel(records, height);
}
