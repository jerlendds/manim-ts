// Local, private cache. Keep database transactions synchronous and never hold
// a lock while waiting for a compiler, a child process or a font provider.
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { TextOutlines, TextOutlineProvider } from "../mobject/svg/text.js";
import { fontCacheKey } from "../mobject/svg/font-scope.js";
import type { LegacyTexProvider } from "../mobject/svg/old-tex.js";

export const CACHE_SIZE = 1_000_000_000;
const maxEntry = 16 * 1024 * 1024;
export interface CacheOptions {
  directory: string;
  /** Include installed font files, tooling, templates and provider settings. */
  identity: string;
}
const digest = (s: string) => createHash("sha256").update(s).digest("hex");

async function database<T>(directory: string, body: (db: DatabaseSync) => T) {
  const { DatabaseSync } = await import("node:sqlite");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, "manim-ts-v1.sqlite"));
  try {
    db.exec(`PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1500;
 CREATE TABLE IF NOT EXISTS entries(
 key TEXT PRIMARY KEY, content TEXT NOT NULL, checksum TEXT NOT NULL,
 bytes INTEGER NOT NULL, accessed INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS recency ON entries(accessed);
 BEGIN IMMEDIATE`);
    const result = body(db);
    db.exec("COMMIT");
    return result;
  } finally {
    db.close();
  }
}

export function clear_cache(directory: string) {
  return database(directory, (db) => {
    db.exec("DELETE FROM entries");
  });
}

/** Cache UTF-8 compiler products; caller keys are explicit, never function source. */
export function cache_on_disk(
  options: CacheOptions,
  compile: (input: string, signal?: AbortSignal) => Promise<string>,
) {
  const { identity, directory } = options;
  if (!identity.trim() || !directory.trim())
    throw new TypeError("Expected cache directory and provider identity");
  return async (input: string, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const key = digest(JSON.stringify([identity, input]));
    const hit = await database(directory, (db) => {
      const row = db
        .prepare(
          "SELECT content,checksum FROM entries WHERE key=? AND bytes BETWEEN 0 AND ? AND length(CAST(content AS BLOB))=bytes",
        )
        .get(key, maxEntry);
      if (!row) return;
      if (
        typeof row.content !== "string" ||
        digest(row.content) !== row.checksum
      ) {
        db.prepare("DELETE FROM entries WHERE key=?").run(key);
        return;
      }
      db.prepare("UPDATE entries SET accessed=? WHERE key=?").run(
        Date.now(),
        key,
      );
      return row.content;
    });
    signal?.throwIfAborted();
    if (hit !== undefined) return hit;
    const value = await compile(input, signal);
    signal?.throwIfAborted();
    const size = Buffer.byteLength(value);
    if (size <= maxEntry)
      await database(directory, (db) => {
        signal?.throwIfAborted();
        db.prepare("INSERT OR REPLACE INTO entries VALUES(?,?,?,?,?)").run(
          key,
          value,
          digest(value),
          size,
          Date.now(),
        );
        const used = db
          .prepare("SELECT SUM(bytes+256) AS total FROM entries")
          .get()?.total;
        if (typeof used === "number" && used > CACHE_SIZE) {
          db.prepare(
            `DELETE FROM entries WHERE key IN
 (SELECT key FROM (SELECT key,SUM(bytes+256) OVER(ORDER BY accessed DESC,rowid DESC) AS cost FROM entries) WHERE cost>?)`,
          ).run(CACHE_SIZE);
        }
      });
    return value;
  };
}
async function cachedOutlines(
  options: CacheOptions,
  key: string,
  render: () => Promise<TextOutlines>,
  signal?: AbortSignal,
): Promise<TextOutlines> {
  const load = cache_on_disk(options, async () =>
    JSON.stringify(await render()),
  );
  const value: unknown = JSON.parse(await load(key, signal));
  if (
    !value ||
    typeof value !== "object" ||
    !("svg_string" in value) ||
    typeof value.svg_string !== "string" ||
    !("reference_height" in value) ||
    typeof value.reference_height !== "number" ||
    !Number.isFinite(value.reference_height) ||
    value.reference_height <= 0
  )
    throw new TypeError("Invalid cached outline");
  const result: TextOutlines = {
    svg_string: value.svg_string,
    reference_height: value.reference_height,
  };
  if ("font_size_for_unit_height" in value) {
    const size = value.font_size_for_unit_height;
    if (typeof size !== "number" || !Number.isFinite(size) || size <= 0)
      throw new TypeError("Invalid cached calibration");
    result.font_size_for_unit_height = size;
  }
  if ("painted_svg_string" in value) {
    if (typeof value.painted_svg_string !== "string")
      throw new TypeError("Invalid painted outline");
    result.painted_svg_string = value.painted_svg_string;
  }
  return result;
}
export function cachedText(
  provider: TextOutlineProvider,
  options: CacheOptions,
): TextOutlineProvider {
  return (text, style, signal) =>
    cachedOutlines(
      options,
      JSON.stringify(["text", text, style, fontCacheKey()]),
      () => provider(text, style, signal),
      signal,
    );
}
export function cachedTex(
  provider: LegacyTexProvider,
  options: CacheOptions,
): LegacyTexProvider {
  return (content, preamble, signal, template) =>
    cachedOutlines(
      options,
      JSON.stringify(["tex", content, preamble, template]),
      () => provider(content, preamble, signal, template),
      signal,
    );
}
