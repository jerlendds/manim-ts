// Explicit exports are the ES module equivalent of inspect.getmembers.
// A scene constructor must forward the supplied camera and frame rate.
import { Camera, ThreeDCamera } from "./camera/camera.js";
import { Scene, ThreeDScene } from "./scene/scene.js";
import { color_to_rgba } from "./utils/color.js";
import type { loadConfig } from "./config.js";

export type SceneClass = new (
  camera: Camera,
  fps: number,
  emit?: Scene["emit"],
) => Scene;
export function is_child_scene(value: unknown): value is SceneClass {
  return (
    typeof value === "function" &&
    value !== Scene &&
    value.prototype instanceof Scene
  );
}
export function get_scene_classes(module: unknown): SceneClass[] {
  if (!module || typeof module !== "object")
    throw new TypeError("Expected a scene module");
  if ("SCENES_IN_ORDER" in module) {
    const order: unknown = module.SCENES_IN_ORDER;
    if (!Array.isArray(order) || !order.every(is_child_scene))
      throw new TypeError("SCENES_IN_ORDER must contain Scene subclasses");
    return [...order];
  }
  const members: SceneClass[] = [];
  for (const name of Object.keys(module).sort()) {
    const candidate: unknown = Reflect.get(module, name);
    if (is_child_scene(candidate) && !members.includes(candidate))
      members.push(candidate);
  }
  return members;
}
export function scene_choices(classes: readonly SceneClass[]) {
  return classes
    .map(
      (cls, i) =>
        String(i + 1).padStart(String(classes.length).length, "0") +
        ": " +
        cls.name,
    )
    .join("\n");
}
export function parse_scene_choice(
  classes: readonly SceneClass[],
  input: string,
) {
  return input
    .replaceAll(" ", "")
    .split(",")
    .map((name) => {
      const selected = /^\d+$/.test(name)
        ? classes[Number(name) - 1]
        : classes.find((c) => c.name === name);
      if (!selected) throw new RangeError("Invalid scene choice: " + name);
      return selected;
    });
}
export function note_missing_scenes(
  names: Iterable<string>,
  available: Iterable<string>,
  warn: (message: string) => void = console.warn,
) {
  const known = new Set(available);
  for (const name of names)
    if (!known.has(name)) warn("No scene named " + name + " found");
}
export async function prompt_user_for_choice(
  classes: readonly SceneClass[],
  prompt?: (menu: string) => Promise<string>,
) {
  const menu = scene_choices(classes);
  if (!prompt) throw new RangeError("Specify scene names or -a:\n" + menu);
  return parse_scene_choice(classes, await prompt(menu));
}
export function get_indent(lines: readonly string[], line: number) {
  for (let i = Math.min(line, lines.length) - 1; i >= 0; i--) {
    const text = lines[i]?.trimEnd();
    if (!text) continue;
    return " ".repeat(
      text.length -
        text.trimStart().length +
        (text.endsWith(":") || text.endsWith("{") ? 4 : 0),
    );
  }
  return "";
}
export async function get_scenes_to_render(
  classes: readonly SceneClass[],
  names: readonly string[],
  all = false,
  prompt?: (menu: string) => Promise<string>,
  warn: (message: string) => void = console.warn,
) {
  if (!classes.length)
    throw new RangeError("No exported Scene subclasses found");
  if (all || classes.length === 1) return [...classes];
  const byName = new Map(classes.map((cls) => [cls.name, cls]));
  note_missing_scenes(names, byName.keys(), warn);
  const selected = names.flatMap((name) => byName.get(name) ?? []);
  return selected.length ? selected : prompt_user_for_choice(classes, prompt);
}
export interface SceneRunOptions {
  presenter_mode?: boolean;
  skip_animations?: boolean;
  start_at_animation_number?: number;
  end_at_animation_number?: number;
}
export function scene_from_class(
  cls: SceneClass,
  config: ReturnType<typeof loadConfig>,
  options: SceneRunOptions = {},
  emit?: Scene["emit"],
) {
  const { resolution, fps, background_color, background_opacity } =
    config.camera;
  const cameraType =
    cls === ThreeDScene || cls.prototype instanceof ThreeDScene
      ? ThreeDCamera
      : Camera;
  const camera = new cameraType(
    ...resolution,
    color_to_rgba(background_color, background_opacity),
    undefined,
    undefined,
    [config.constants.FRAME_WIDTH, config.constants.FRAME_HEIGHT],
  );
  camera.bundle_draws = config.camera.bundle_draws;
  camera.draw_together = config.camera.draw_together;
  const scene = new cls(camera, fps, emit);
  if (scene.camera !== camera || scene.fps !== fps)
    throw new TypeError(cls.name + " must forward camera and fps to super()");
  Object.assign(scene.key_bindings, config.key_bindings);
  scene.default_wait_time = config.scene.default_wait_time;
  scene.invert_zoom_scroll = config.scene.invert_zoom_scroll;
  scene.preview_while_skipping = config.scene.preview_while_skipping;
  scene.show_animation_progress = config.scene.show_animation_progress;
  scene.presenter_mode = options.presenter_mode ?? false;
  scene.skip_animations = options.skip_animations ?? false;
  scene.set_animation_range(
    options.start_at_animation_number,
    options.end_at_animation_number,
  );
  return scene;
}
export async function compute_total_frames(
  cls: SceneClass,
  config: ReturnType<typeof loadConfig>,
  options: SceneRunOptions = {},
) {
  const scene = scene_from_class(cls, config, {
    ...options,
    skip_animations: true,
  });
  await scene.run();
  return Math.trunc((scene.time - scene.skip_time) * config.camera.fps);
}
