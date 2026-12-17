import { realpath, stat } from "node:fs/promises";
import { registerHooks } from "node:module";
import { extname } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
const runtime = new URL("./", import.meta.url).href;
export async function importRevision(revision: {
  url: string;
  source?: string;
}): Promise<unknown> {
  const token = randomUUID();
  const entry = new URL(revision.url);
  entry.searchParams.set("manim-revision", token);
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const resolved = next(specifier, context);
      if (
        !context.parentURL ||
        new URL(context.parentURL).searchParams.get("manim-revision") !==
          token ||
        !specifier.startsWith(".") ||
        !resolved.url.startsWith("file:") ||
        resolved.url.includes("/node_modules/") ||
        resolved.url.startsWith(runtime)
      )
        return resolved;
      const child = new URL(resolved.url);
      if (!/\.[cm]?[jt]s$/.test(child.pathname)) return resolved;
      child.searchParams.set("manim-revision", token);
      return { ...resolved, url: child.href };
    },
    load(url, context, next) {
      return revision.source !== undefined && url === entry.href
        ? { format: "module", source: revision.source, shortCircuit: true }
        : next(url, context);
    },
  });
  try {
    return await import(entry.href);
  } finally {
    hooks.deregister();
  }
}

export class ModuleLoader {
  /** Importing runs top-level code: only supply modules you trust. */
  static async get_module(
    file: string | null,
    is_during_reload = false,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (file === null) return null;
    const path = await realpath(file);
    if (
      ![".ts", ".mts", ".js", ".mjs"].includes(extname(path)) ||
      !(await stat(path)).isFile()
    )
      throw new TypeError("Expected a TypeScript or JavaScript ESM file");
    signal?.throwIfAborted();
    const url = pathToFileURL(path).href;
    return is_during_reload ? importRevision({ url }) : import(url);
  }
}
