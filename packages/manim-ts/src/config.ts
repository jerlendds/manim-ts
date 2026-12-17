import { parseDocument } from "yaml";
import { defaults } from "./defaults.js";
import { dimensions } from "./constants.js";
type Settings = ReturnType<typeof defaults>;
export type Overrides = { [K in keyof Settings]?: Partial<Settings[K]> };
function mapping(v: unknown): v is Record<string, unknown> {
  return (
    typeof v === "object" &&
    v !== null &&
    Object.getPrototypeOf(v) === Object.prototype
  );
}
function merge(dst: unknown, src: unknown, path = "") {
  if (!mapping(dst) || !mapping(src))
    throw new TypeError("Expected mapping: " + path);
  for (const [key, val] of Object.entries(src)) {
    const name = path + key;
    if (!Object.hasOwn(dst, key))
      throw new TypeError("Unsupported setting: " + name);
    if (mapping(dst[key])) merge(dst[key], val, name + ".");
    else if (
      typeof val !== typeof dst[key] ||
      (typeof val === "number" && !Number.isFinite(val))
    )
      throw new TypeError("Invalid setting: " + name);
    else dst[key] = val;
  }
}
export function parseYaml(source: string): Record<string, unknown> {
  if (!source.trim()) return {};
  if (source.length > 1048576)
    throw new RangeError("Configuration exceeds 1 Mi characters");
  const doc = parseDocument(source);
  if (doc.errors.length || doc.warnings.length)
    throw new SyntaxError([...doc.errors, ...doc.warnings].join("; "));
  const result: unknown = doc.toJS({ maxAliasCount: 0 }) ?? {};
  if (!mapping(result))
    throw new TypeError("Expected YAML configuration mapping");
  return result;
}

function windowPair(
  value: string,
  size: boolean,
): readonly [number, number] | undefined {
  if (!value) return;
  const parts = /^\(\s*(-?\d+)\s*,\s*(-?\d+)\s*\)$/.exec(value);
  if (!parts) throw new RangeError("Expected window tuple (x, y)");
  const pair = [Number(parts[1]), Number(parts[2])] as const;
  if (pair.some((n) => !Number.isSafeInteger(n) || (size && n <= 0)))
    throw new RangeError("Invalid window geometry");
  return pair;
}
export function loadConfig(
  cwdYaml: string | Record<string, unknown> = "",
  explicitYaml: string | Record<string, unknown> = "",
  overrides: Overrides = {},
) {
  const settings = defaults();
  const config = {
    ...settings,
    directories: { ...settings.directories, removed_mirror_prefix: "" },
    window: { ...settings.window, position: "", size: "" },
  };
  for (const source of [cwdYaml, explicitYaml])
    merge(config, typeof source === "string" ? parseYaml(source) : source);
  merge(config, overrides);
  const camera = config.camera;
  const match = /^\(\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(camera.resolution);
  if (
    !match ||
    camera.fps <= 0 ||
    camera.background_opacity < 0 ||
    camera.background_opacity > 1 ||
    !/^#[\da-f]{6}$/i.test(camera.background_color)
  )
    throw new RangeError("Invalid camera configuration");
  const resolution: readonly [number, number] = [
    Number(match[1]),
    Number(match[2]),
  ];
  return {
    ...config,
    window: {
      ...config.window,
      position: windowPair(config.window.position, false),
      size: windowPair(config.window.size, true),
    },
    camera: { ...camera, resolution },
    constants: dimensions(...resolution, config.sizes.frame_height),
  };
}

import { Scene } from "./scene/scene.js";
import { scene_from_class } from "./extract-scene.js";
/** Bind scene, key, and camera settings; other categories remain available to host adapters. */
export function configuredScene(
  config: ReturnType<typeof loadConfig>,
  emit?: ConstructorParameters<typeof Scene>[2],
) {
  return scene_from_class(Scene, config, {}, emit);
}
