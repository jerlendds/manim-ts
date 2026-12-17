#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createInterface } from "node:readline/promises";
import { dirname } from "node:path";

import { parse_cli, initialize_manim_config, logLevel } from "./cli-config.js";
import {
  get_scene_classes,
  get_scenes_to_render,
  compute_total_frames,
  scene_from_class,
  scene_choices,
} from "./extract-scene.js";
import { launchBrowser, withBrowserRenderer } from "./cli-browser.js";
import { SceneFileWriter } from "./scene/scene-file-writer.js";
import { clear_cache } from "./utils/cache.js";
import { ModuleLoader } from "./module-loader.js";
import { TerminalEmbed } from "./cli-embed.js";
export { insert_embed_line_to_module } from "./cli-embed.js";
export * from "./cli-config.js";
export * from "./extract-scene.js";

const help = `manim-ts [flags] FILE [SCENE ...]
Run trusted local ESM scenes using Chromium. No flags: interactive preview.
  -e, --embed LINE        Trusted terminal cells after LINE inside async construct
  --autoreload            Refresh local exports before each embedded cell
  --log-level LEVEL       DEBUG, INFO, WARNING, ERROR or CRITICAL
  --list                  List exported scenes without running construct
  -a, --write_all         Select all scenes in module order
  -w, --write_file        Write a movie; combine with -s for a final PNG
  -s, --skip_animations   Skip animations
  -n START[,END]          Animation range (exclusive end)
  -p, --presenter_mode    Space/Right advances; Escape closes preview
  -f, --full_screen       Start Chromium fullscreen
  -l, -m, --hd, --uhd     Resolution preset
  -r WIDTHxHEIGHT --fps N -c '#RRGGBB'
  -t, --transparent       MOV with alpha, or RGBA PNG
  -i, --gif               Animated GIF
  --video_dir DIR --file_name STEM --vcodec NAME --pix_fmt FORMAT
  --subdivide --prerun --show_animation_progress --leave_progress_bars
  --config_file YAML --clear-cache --quiet
  -o, --open              Open output with xdg-open; --finder opens directory
  --backend webgl2|webgpu --chromium PATH`;
async function choose(menu: string) {
  const io = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await io.question(
      menu + "\nSelect scenes by name or number, comma-separated: ",
    );
  } finally {
    io.close();
  }
}
async function openFile(path: string, reveal: boolean) {
  await promisify(execFile)("xdg-open", [reveal ? dirname(path) : path], {
    timeout: 15000,
    maxBuffer: 65536,
  });
}
export { ModuleLoader };
export function get_module(file: string, signal?: AbortSignal) {
  return ModuleLoader.get_module(file, false, signal);
}
export async function main(
  argv = process.argv.slice(2),
  signal = new AbortController().signal,
) {
  const args = parse_cli(argv);
  if (args.help) {
    console.log(help);
    return;
  }
  if (args.version) {
    const pkg: unknown = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    );
    if (
      !pkg ||
      typeof pkg !== "object" ||
      !("version" in pkg) ||
      typeof pkg.version !== "string"
    )
      throw new Error("Missing package version");
    console.log("manim-ts " + pkg.version);
    if (!args.file) return;
  }
  return run_scenes(args, signal);
}
export async function run_scenes(
  args: ReturnType<typeof parse_cli>,
  signal = new AbortController().signal,
) {
  const {
    config,
    scene: settings,
    run,
    writer,
    dirs,
  } = await initialize_manim_config(args);
  if (args["clear-cache"]) {
    await clear_cache(dirs.cache);
    if (!args.file) return;
  }
  if (!args.file)
    throw new TypeError("Supply a trusted local scene module. See --help.");
  if (args.embed && !process.stdin.isTTY)
    throw new Error("--embed requires a trusted terminal");
  const terminal = args.embed
    ? new TerminalEmbed(
        args.file,
        Number(args.embed),
        config.embed.autoreload,
        signal,
      )
    : undefined;
  let module = terminal
    ? await terminal.start()
    : await get_module(args.file, signal);
  const classes = get_scene_classes(module);
  if (args.list) {
    console.log(scene_choices(classes));
    return;
  }
  const level = logLevel(config.log_level);
  const select = (classes: ReturnType<typeof get_scene_classes>) =>
    get_scenes_to_render(
      classes,
      !args.scene_names.length && terminal?.sceneName && !args.write_all
        ? [terminal.sceneName]
        : args.scene_names,
      args.write_all,
      process.stdin.isTTY ? choose : undefined,
      (message) => {
        if (level <= logLevel("ERROR")) console.error(message);
      },
    );
  let selected = await select(classes);
  if (args.write_file && selected.length > 1 && args.file_name)
    throw new TypeError("A shared --file_name would overwrite another scene");
  const preview = run.show_in_window;
  const browser = await launchBrowser({
    preview,
    fullScreen: config.window.full_screen,
    position: config.window.position,
    size: config.window.size,
    executablePath: args.chromium,
  });
  try {
    while (true) {
      for (const cls of selected) {
        signal.throwIfAborted();
        const total_frames =
          args.prerun && writer.write_to_movie
            ? await compute_total_frames(cls, config, settings)
            : undefined;
        if (level === logLevel("DEBUG"))
          console.debug(
            "Rendering",
            cls.name,
            args.backend,
            config.camera.resolution,
          );
        const scene = scene_from_class(cls, config, settings);
        terminal?.attach(scene);
        const { width, height, samples } = scene.camera;
        const backend = args.backend;
        await withBrowserRenderer(
          browser,
          scene,
          { width, height, samples, preview, backend },
          signal,
          async (host) => {
            if (preview) {
              await scene.run_presented(host, {
                presenter_mode: args.presenter_mode,
              });
              return;
            }
            const progress = !run.quiet && scene.show_animation_progress;
            const output = new SceneFileWriter(scene, {
              ...writer,
              renderer: host.renderer,
              total_frames,
              signal,
              openFile,
              onReady: (path) => {
                if (level <= logLevel("INFO")) console.log(path);
              },
              onProgress: progress
                ? (current, total, description) => {
                    process.stderr.write(
                      "\r" +
                        cls.name +
                        " " +
                        description +
                        " " +
                        current +
                        (total ? "/" + total : ""),
                    );
                  }
                : undefined,
            });
            try {
              await scene.run(output);
            } finally {
              if (progress)
                process.stderr.write(
                  config.scene.leave_progress_bars ? "\n" : "\r\x1b[2K",
                );
            }
          },
        );
        if (terminal?.requested) break;
      }
      if (!terminal?.requested) break;
      module = await terminal.start();
      selected = await select(get_scene_classes(module));
    }
  } finally {
    await browser.close();
  }
}
if (import.meta.main) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once("SIGINT", abort);
  try {
    await main(undefined, controller.signal);
  } catch (error) {
    process.exitCode = controller.signal.aborted ? 130 : 2;
    if (!controller.signal.aborted)
      console.error(error instanceof Error ? error.message : error);
  } finally {
    process.off("SIGINT", abort);
  }
}
