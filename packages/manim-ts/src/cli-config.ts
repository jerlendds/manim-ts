import { parseArgs } from "node:util";
import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { loadConfig, parseYaml } from "./config.js";
import { get_directories, mirror_output_path } from "./assets.js";
import { color_to_hex } from "./utils/color.js";
import type { SceneFileWriterOptions } from "./scene/scene-file-writer.js";

export function parse_cli(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      embed: { type: "string", short: "e" },
      "log-level": { type: "string" },
      autoreload: { type: "boolean" },
      list: { type: "boolean" },
      write_file: { type: "boolean", short: "w" },
      skip_animations: { type: "boolean", short: "s" },
      low_quality: { type: "boolean", short: "l" },
      medium_quality: { type: "boolean", short: "m" },
      hd: { type: "boolean" },
      uhd: { type: "boolean" },
      full_screen: { type: "boolean", short: "f" },
      presenter_mode: { type: "boolean", short: "p" },
      gif: { type: "boolean", short: "i" },
      transparent: { type: "boolean", short: "t" },
      vcodec: { type: "string" },
      pix_fmt: { type: "string" },
      quiet: { type: "boolean", short: "q" },
      write_all: { type: "boolean", short: "a" },
      open: { type: "boolean", short: "o" },
      finder: { type: "boolean" },
      subdivide: { type: "boolean" },
      file_name: { type: "string" },
      start_at_animation_number: { type: "string", short: "n" },
      resolution: { type: "string", short: "r" },
      fps: { type: "string" },
      color: { type: "string", short: "c" },
      leave_progress_bars: { type: "boolean" },
      show_animation_progress: { type: "boolean" },
      prerun: { type: "boolean" },
      video_dir: { type: "string" },
      config_file: { type: "string" },
      "clear-cache": { type: "boolean" },
      backend: { type: "string" },
      chromium: { type: "string" },
    },
  });
  const [file, ...scene_names] = positionals;
  const backend = values.backend ?? "webgl2";
  if (backend !== "webgl2" && backend !== "webgpu")
    throw new TypeError("Expected --backend webgl2 or webgpu");
  const write_file = !!(values.write_file || values.open || values.finder);
  if (
    values.embed !== undefined &&
    (!/^[1-9]\d*$/.test(values.embed) ||
      !Number.isSafeInteger(Number(values.embed)))
  )
    throw new RangeError("Expected a positive embed line");
  if (values.embed !== undefined && (write_file || values.list))
    throw new TypeError("Embed requires preview mode");
  const log_level = values["log-level"]?.toUpperCase();
  if (log_level !== undefined) logLevel(log_level);
  if (values.presenter_mode && write_file)
    throw new TypeError("Presenter controls require a preview");
  if (
    values.fps !== undefined &&
    (!/^\d+$/.test(values.fps) ||
      !Number.isSafeInteger(Number(values.fps)) ||
      Number(values.fps) < 1)
  )
    throw new RangeError("Expected a positive integer frame rate");
  const selected: "webgl2" | "webgpu" = backend;
  return {
    ...values,
    log_level,
    file,
    scene_names,
    backend: selected,
    write_file,
  };
}
export type CliArgs = ReturnType<typeof parse_cli>;
export function get_animations_numbers(args: CliArgs): [number?, number?] {
  const value = args.start_at_animation_number;
  if (value === undefined) return [];
  if (!/^\d+(,\d+)?$/.test(value))
    throw new RangeError("Expected -n START[,END]");
  const [start, end] = value.split(",").map(Number);
  if (
    !Number.isSafeInteger(start) ||
    (end !== undefined && !Number.isSafeInteger(end))
  )
    throw new RangeError("Animation index out of range");
  return [start, end];
}
export function get_file_ext(args: CliArgs) {
  return args.transparent ? ".mov" : args.gif ? ".gif" : ".mp4";
}
export function get_resolution_from_args(
  args: CliArgs,
  options: ReturnType<typeof loadConfig>["resolution_options"],
) {
  if (args.resolution !== undefined) {
    const match = /^(\d+)x(\d+)$/.exec(args.resolution);
    if (!match) throw new RangeError("Expected -r WIDTHxHEIGHT");
    return "(" + match[1] + ", " + match[2] + ")";
  }
  return args.low_quality
    ? options.low
    : args.medium_quality
      ? options.med
      : args.hd
        ? options.high
        : args.uhd
          ? options["4k"]
          : undefined;
}
async function readYaml(path: string, optional = false) {
  try {
    const file = await open(path, "r");
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 1048576)
        throw new RangeError("Expected regular YAML file up to 1 MiB: " + path);
      return await file.readFile("utf8");
    } finally {
      await file.close();
    }
  } catch (error) {
    if (
      optional &&
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    )
      return "";
    throw error;
  }
}
const levels = ["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"];
export function logLevel(name: string) {
  const level = levels.indexOf(name.toUpperCase());
  if (level < 0)
    throw new RangeError("Expected log level " + levels.join(", "));
  return level;
}
export function get_manim_dir() {
  return resolve(import.meta.dirname, "..");
}
export async function load_yaml(path: string) {
  return parseYaml(await readYaml(path, true));
}
type Config = ReturnType<typeof loadConfig>;
export function update_directory_config(config: Config) {
  const dirs = get_directories(config.directories);
  Object.assign(config.directories, dirs);
  return dirs;
}
export function update_window_config(config: Config, args: CliArgs) {
  if (args.full_screen) config.window.full_screen = true;
  return config.window;
}
export function update_camera_config(config: Config, args: CliArgs) {
  const resolution = get_resolution_from_args(args, config.resolution_options);
  const camera = config.camera;
  if (resolution) {
    const parsed = loadConfig("", "", {
      camera: { resolution },
      sizes: config.sizes,
    });
    camera.resolution = parsed.camera.resolution;
    config.constants = parsed.constants;
  }
  if (args.fps) camera.fps = Number(args.fps);
  if (args.transparent) camera.background_opacity = 0;
  if (args.color !== undefined)
    camera.background_color = color_to_hex(args.color);
  return camera;
}
export function update_embed_config(config: Config, args: CliArgs) {
  if (args.autoreload) config.embed.autoreload = true;
  return config.embed;
}
export function update_run_config(config: Config, args: CliArgs) {
  const run = {
    file_name: args.file,
    embed_line: args.embed === undefined ? undefined : Number(args.embed),
    is_reload: false,
    prerun: !!args.prerun,
    scene_names: [...args.scene_names],
    quiet: !!(args.quiet || args.write_all),
    write_all: !!args.write_all,
    show_in_window: !args.write_file,
  };
  Object.assign(config, { run });
  return run;
}
export function update_scene_config(config: Config, args: CliArgs) {
  const [start_at_animation_number, end_at_animation_number] =
    get_animations_numbers(args);
  if (args.leave_progress_bars) config.scene.leave_progress_bars = true;
  if (args.show_animation_progress) config.scene.show_animation_progress = true;
  return Object.assign(config.scene, {
    start_at_animation_number,
    end_at_animation_number,
    skip_animations: !!args.skip_animations,
    presenter_mode: !!args.presenter_mode,
  });
}
export function get_output_directory(args: CliArgs, config: Config) {
  const dirs = config.directories;
  const output = args.video_dir || get_directories(dirs).output;
  return dirs.mirror_module_path && args.file
    ? mirror_output_path(
        output,
        args.file,
        resolve(dirs.removed_mirror_prefix || dirs.base),
      )
    : output;
}
export function update_file_writer_config(config: Config, args: CliArgs) {
  const output_directory = get_output_directory(args, config);
  const movie_file_extension = get_file_ext(args);
  const writer: SceneFileWriterOptions = {
    ...config.file_writer,
    output_directory,
    file_name: args.file_name,
    write_to_movie: args.write_file && !args.skip_animations,
    save_last_frame: args.write_file && !!args.skip_animations,
    subdivide_output: args.subdivide,
    quiet: args.quiet,
    movie_file_extension,
    png_mode: args.transparent ? "RGBA" : "RGB",
    open_file_upon_completion: args.open,
    show_file_location_upon_completion: args.finder,
  };
  if (args.vcodec) writer.video_codec = args.vcodec;
  else if (args.transparent) {
    writer.video_codec = "prores_ks";
    writer.pixel_format = "";
  } else if (args.gif) {
    writer.video_codec = "";
    writer.pixel_format = "rgb8";
  }
  if (args.pix_fmt) writer.pixel_format = args.pix_fmt;
  return Object.assign(config.file_writer, writer);
}
export async function initialize_manim_config(args: CliArgs) {
  const cwd = await load_yaml("custom_config.yml");
  const explicit = args.config_file ? await load_yaml(args.config_file) : {};
  const config = loadConfig(cwd, explicit);
  config.log_level = args.log_level ?? config.log_level.toUpperCase();
  logLevel(config.log_level);
  const dirs = update_directory_config(config);
  update_window_config(config, args);
  update_camera_config(config, args);
  if (
    config.camera.resolution.some((d) => d > 8192) ||
    config.camera.fps > 1000
  )
    throw new RangeError(
      "CLI supports up to 8192 pixels per dimension and 1000 fps",
    );
  const writer = update_file_writer_config(config, args);
  const scene = update_scene_config(config, args);
  const run = update_run_config(config, args);
  update_embed_config(config, args);
  return {
    config: { ...config, run, scene, file_writer: writer },
    writer,
    dirs,
    scene,
    run,
  };
}
