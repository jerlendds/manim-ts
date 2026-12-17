// Node-only authoring adapter. Neither module loading nor a terminal cell
// is a sandbox. This host is installed only by explicit interactive -e.
import { spawnSync } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { extname } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { compileFunction } from "node:vm";
import { importRevision } from "./module-loader.js";
import { get_indent } from "./extract-scene.js";
import * as engine from "./index.js";
import {
  InteractiveSceneEmbed,
  type EmbeddedHost,
} from "./scene/scene-embed.js";
import { EndScene, type Scene } from "./scene/scene.js";

export function insert_embed_line_to_module(source: string, line: number) {
  const lines = source.split(/\r\n?|\n/);
  if (!Number.isSafeInteger(line) || line < 1 || line > lines.length)
    throw new RangeError("Expected a source line inside async construct()");
  let sceneName: string | undefined;
  for (const text of lines.slice(0, line)) {
    const match = /^\s*(?:export\s+)?(?:default\s+)?class\s+([\w$]+)/.exec(
      text,
    );
    if (match) sceneName = match[1];
  }
  lines.splice(line, 0, get_indent(lines, line) + ";await this.embed();");
  return { source: lines.join("\n"), sceneName };
}
type Revision = { url: string; source: string; sceneName?: string };
async function prepare(file: string, line: number): Promise<Revision> {
  const path = await realpath(file),
    ext = extname(path),
    info = await stat(path);
  if (
    !info.isFile() ||
    ![".ts", ".mts", ".js", ".mjs"].includes(ext) ||
    info.size > 8 * 1024 * 1024
  )
    throw new TypeError("Expected a trusted local ESM scene up to 8 MiB");
  const inserted = insert_embed_line_to_module(
    await readFile(path, "utf8"),
    line,
  );
  const source = ext.endsWith("ts")
    ? stripTypeScriptTypes(inserted.source)
    : inserted.source;
  // Parse the exact bytes to be installed, without executing module code.
  const check = spawnSync(
    process.execPath,
    ["--input-type=module", "--check"],
    {
      input: source,
      encoding: "utf8",
      timeout: 10000,
      maxBuffer: 65536,
      env: { ...process.env, NODE_OPTIONS: "" },
    },
  );
  if (check.error) throw check.error;
  if (check.status !== 0)
    throw new SyntaxError(check.stderr || "Invalid scene module");
  return {
    url: pathToFileURL(path).href,
    source,
    sceneName: inserted.sceneName,
  };
}

function report(error: unknown) {
  console.error(error instanceof Error ? error.message : error);
}

export class TerminalEmbed implements EmbeddedHost {
  private pending?: Revision;
  private namespace: unknown;
  private revisions = 0;
  private line: number;
  private state: Record<string, unknown> = {};
  requested = false;
  sceneName?: string;
  constructor(
    private file: string,
    line: number,
    private autoreload: boolean,
    private signal: AbortSignal,
  ) {
    this.line = line;
  }
  private async load(revision: Revision) {
    this.signal.throwIfAborted();
    // ESM module graphs cannot be explicitly unloaded.
    if (++this.revisions > 256)
      throw new RangeError("Restart preview after 256 module revisions");
    this.namespace = await importRevision(revision);
    return this.namespace;
  }
  async start() {
    const revision = this.pending ?? (await prepare(this.file, this.line));
    this.pending = undefined;
    this.requested = false;
    this.sceneName = revision.sceneName;
    this.state = {};
    return this.load(revision);
  }
  async validate_syntax(line = this.line) {
    try {
      this.pending = await prepare(this.file, line);
      return true;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      report(error);
      return false;
    }
  }
  reload(line = this.line) {
    if (!this.pending) throw new Error("Validate the entry before reload");
    this.line = line;
    this.requested = true;
  }
  async before_cell() {
    await this.load(await prepare(this.file, this.line));
  }
  private async execute(
    source: string,
    scene: Scene,
    shell: InteractiveSceneEmbed,
  ) {
    if (source.length > 65536)
      throw new RangeError("Cell exceeds 64 Ki characters");
    const body = stripTypeScriptTypes(
      "async function cell(){\n" + source + "\n}",
    );
    const run = compileFunction(
      '"use strict";\n' + body + "\nreturn cell.call(scene);",
      ["scene", "m", "api", "local", "state"],
      { filename: "manim-cell.ts" },
    );
    const result: unknown = await run(
      scene,
      engine,
      shell.get_shortcuts(),
      this.namespace,
      this.state,
    );
    if (result !== undefined) console.log(result);
  }
  async launch(shell: InteractiveSceneEmbed) {
    const scene = shell.scene,
      host = scene.get_window();
    if (!host) throw new Error("Terminal embed requires a presentation");
    if (this.autoreload) shell.auto_reload();
    const io = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    const stop = new AbortController();
    const signal = AbortSignal.any([this.signal, stop.signal]);
    io.once("close", () => stop.abort());
    io.once("SIGINT", () => stop.abort());
    console.log(
      "Trusted TypeScript: scene, m, api, local, state. .reload [line] or .exit",
    );
    try {
      while (!signal.aborted && !this.requested) {
        // Like enable_gui, pump zero-dt updates while idle. Drain the last
        // presentation before handing control to a cell that may animate.
        let ready = false;
        const input = io
          .question("manim> ", { signal })
          .then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          )
          .finally(() => {
            ready = true;
          });
        await shell.enable_gui(() => ready, signal);
        const result = await input;
        if ("error" in result) throw result.error;
        if (signal.aborted) break;
        const source = result.value.trim();
        if (!source) continue;
        if (source === ".exit") break;
        try {
          const command = /^\.reload(?:\s+(\d+))?$/.exec(source);
          if (command)
            await shell.reload_scene(
              command[1] ? Number(command[1]) : undefined,
            );
          else await shell.run_cell((s) => this.execute(source, s, shell));
        } catch (error) {
          if (error instanceof EndScene) throw error;
          report(error);
        }
      }
    } catch (error) {
      if (
        !signal.aborted ||
        !(error instanceof Error && error.name === "AbortError")
      )
        throw error;
    } finally {
      stop.abort();
      io.close();
    }
  }
  attach(scene: Scene) {
    scene.embed_session = new InteractiveSceneEmbed(scene, this);
  }
}
