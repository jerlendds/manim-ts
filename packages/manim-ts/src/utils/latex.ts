// Linux-only, opt-in adapter for trusted TeX documents. Never fall back to an unrestricted invocation.
import { execFile } from "node:child_process";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { readFileSync } from "node:fs";
import { parseDocument } from "yaml";
import { createHash } from "node:crypto";
import { cache_on_disk, type CacheOptions } from "./cache.js";
import { defaults } from "../defaults.js";
import { get_svg_content_height } from "../mobject/svg/svg.js";

const execute = promisify(execFile);
export class LatexError extends Error {
  override name = "LatexError";
}
const templates = parseDocument(
  readFileSync(new URL("../../assets/tex_templates.yml", import.meta.url), "utf8"),
);
if (templates.errors.length)
  throw new SyntaxError("Invalid bundled TeX templates");
export function get_tex_template_config(template_name = "default") {
  let name = template_name.toLowerCase().replaceAll(" ", "_");
  if (!templates.has(name)) {
    console.warn(
      "Cannot recognize template " + name + ", falling back to 'default'.",
    );
    name = "default";
  }
  const compiler = templates.getIn([name, "compiler"]),
    preamble = templates.getIn([name, "preamble"]);
  if (typeof compiler !== "string" || typeof preamble !== "string")
    throw new TypeError("Malformed TeX template: " + name);
  return { compiler, preamble };
}
export function get_tex_config(template = "") {
  const { compiler, preamble } = get_tex_template_config(
    template || defaults().tex.template,
  );
  return [compiler, preamble] as const;
}
export function get_full_tex(content: string, preamble = "") {
  return (
    [
      "\\documentclass[preview]{standalone}",
      preamble,
      "\\begin{document}",
      content,
      "\\end{document}",
    ].join("\n\n") + "\n"
  );
}
export async function full_tex_to_svg(
  source: string,
  compiler = "latex",
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (compiler !== "latex" && compiler !== "xelatex")
    throw new TypeError("Unsupported TeX compiler: " + compiler);
  if (process.platform !== "linux")
    throw new Error("Linux Bubblewrap is required for local TeX");
  if (source.length > 65536) throw new RangeError("TeX input budget exceeded");
  const dir = await mkdtemp(join(tmpdir(), "manimts-tex-"));
  try {
    await writeFile(join(dir, "input.tex"), source, { signal });
    const run = (write: boolean, command: string, ...args: string[]) =>
      execute(
        "/usr/bin/bwrap",
        [
          "--unshare-all",          "--new-session",
          "--clearenv",
          "--setenv",
          "PATH",
          "/usr/bin",
          "--setenv",
          "HOME",
          "/tmp",
          "--setenv",
          "openin_any",
          "p",
          "--setenv",
          "openout_any",
          "p",
          ...[
            "/usr",
            "/etc/texmf",
            "/etc/fonts",
            "/var/lib/texmf",
            "/var/cache/fo
            ntconfig",
          ].flatMap((path) => ["--ro-bind", path, path]),
          "--symlink",
          "usr/lib",
          "/lib",
          "--symlink",
          "usr/lib",
          "/lib64",
          "--dev",
          "/dev",
          "--size",
          "33554432",
          "--tmpfs",
          "/tmp",
          write ? "--bind" : "--ro-bind",
          dir,
          "/work",
          "--chdir",
          "/work",
          "/usr/bin/prlimit",
          "--cpu=10",
          "--as=805306368",
          "--fsize=8388608",
          "--nofile=128",
          "--",
          command,
          ...args,
        ],
        {
          timeout: 15000,
          killSignal: "SIGKILL",
          signal,
          maxBuffer: 4194304,
          env: { PATH: "/usr/bin" },
        },
      );
    try {
      await run(
        true,
        "/usr/bin/" + compiler,
        ...(compiler === "xelatex" ? ["-no-pdf"] : []),
        "-no-shell-escape",
        "-interaction=batchmode",
        "-halt-on-error",
        "input.tex",
      );
    } catch (error) {
      signal?.throwIfAborted();
      const detail = await readFile(join(dir, "input.log"), "utf8").then(
        (s) => s.match(/^! ([^\r\n]*(?:\r?\n[^\r\n]*)?)/m)?.[1],
        (failure: unknown) => {
          if (
            failure instanceof Error &&
            "code" in failure &&
            failure.code === "ENOENT"
          )
            return undefined;
          throw new AggregateError(
            [error, failure],
            "Could not read TeX compiler log",
          );
        },
      );
      throw new LatexError(
        detail?.slice(0, 1024) ||
          "LaTeX compilation failed: " +
            (error instanceof Error ? error.message.slice(0, 512) : compiler),
        { cause: error },
      );
    }
    const result = await run(
      false,
      "/usr/bin/dvisvgm",
      compiler === "xelatex" ? "input.xdv" : "input.dvi",
      "-n",
      "-v",
      "0",
      "--stdout",
    ).catch((error: unknown) => {
      signal?.throwIfAborted();
      const message =
        error instanceof Error &&
        "stderr" in error &&
        typeof error.stderr === "string"
          ? error.stderr.trim()
          : "";
      throw new LatexError(
        message.slice(0, 1024) || "dvisvgm failed to convert DVI to SVG",
        { cause: error },
      );
    });
    if (!result.stdout.includes("<svg"))
      throw new LatexError("dvisvgm returned no SVG");
    return result.stdout;
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}
/** One provider represents one stable TeX installation and font environment.
 * Pass loadConfig(...).tex. Use a fresh provider after changing installed assets. */
export function createLatexProvider(
  settings: Partial<ReturnType<typeof defaults>["tex"]> = {},
  disk?: CacheOptions,
) {
  const { template: defaultTemplate, font_size_for_unit_height } = {
    ...defaults().tex,
    ...settings,
  };
  if (
    !Number.isFinite(font_size_for_unit_height) ||
    font_size_for_unit_height <= 0
  )
    throw new RangeError("Invalid TeX font_size_for_unit_height");
  if (disk && (!disk.identity.trim() || !disk.directory.trim()))
    throw new TypeError(
      "Expected a private cache directory and TeX installation identity",
    );
  const cache = disk && { ...disk };
  const entries = new Map<string, string>();
  let bytes = 0,
    generation = 0;
  function clear() {
    entries.clear();
    bytes = 0;
    generation++;
  }
  async function compile(
    content: string,
    additional_preamble = "",
    signal?: AbortSignal,
    template = "",
  ) {
    signal?.throwIfAborted();
    const [compiler, preamble] = get_tex_config(template || defaultTemplate);
    const source = get_full_tex(content, preamble + "\n" + additional_preamble);
    if (source.length > 65536)
      throw new RangeError("TeX input budget exceeded");
    // Hash the resolved document, not a mutable template name. Calibration
    // and user documents share one LRU but never share an abort controller.
    const identity = JSON.stringify([
      "latex-v1",
      compiler,
      "dvisvgm -n -v 0 --stdout",
      cache?.identity,
    ]);
    const key = createHash("sha256")
      .update(identity)
      .update(source)
      .digest("hex");
    const hit = entries.get(key);
    if (hit !== undefined) {
      entries.delete(key);
      entries.set(key, hit);
      return hit;
    }
    const epoch = generation;
    const render = (input: string, cancel?: AbortSignal) =>
      full_tex_to_svg(input, compiler, cancel);
    const svg = await (
      cache ? cache_on_disk({ ...cache, identity }, render) : render
    )(source, signal);
    signal?.throwIfAborted();
    if (epoch === generation && !entries.has(key)) {
      const weight = svg.length * 2;
      if (weight <= 32 * 1024 * 1024) {
        while (entries.size >= 128 || bytes + weight > 32 * 1024 * 1024) {
          const oldest = entries.entries().next();
          if (oldest.done) break;
          entries.delete(oldest.value[0]);
          bytes -= oldest.value[1].length * 2;
        }
        entries.set(key, svg);
        bytes += weight;
      }
    }
    return svg;
  }
  async function outlines(
    content: string,
    additional_preamble = "",
    signal?: AbortSignal,
    template = "",
  ) {
    // Even a formula with its own template uses the configuration's zero.
    const reference_height = get_svg_content_height(
      await compile("0", "", signal),
    );
    if (!(reference_height > 0 && Number.isFinite(reference_height)))
      throw new LatexError("Invalid TeX reference glyph height");
    return {
      svg_string: await compile(content, additional_preamble, signal, template),
      reference_height,
      font_size_for_unit_height,
    };
  }
  return Object.assign(outlines, { latex_to_svg: compile, clear });
}
export const latexOutlines = createLatexProvider();
export const latex_to_svg = latexOutlines.latex_to_svg;
