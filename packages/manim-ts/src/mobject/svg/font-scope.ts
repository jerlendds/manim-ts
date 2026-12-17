// Node counterpart of text_mobject.register_font. Only the child processes
// of a shaping request see its fonts; concurrent scenes keep separate scopes.
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
interface Registration {
  directory: string;
  digest: string;
  config: string;
  active: boolean;
}
const scopes = new AsyncLocalStorage<readonly Registration[]>();
function current() {
  const fonts = scopes.getStore() ?? [];
  if (fonts.some((f) => !f.active))
    throw new Error(
      "The registered font scope has ended; await all shaping requests",
    );
  return fonts;
}
export function fontCacheKey() {
  return current().map((f) => f.digest);
}
export function pangoEnvironment() {
  const font = current().at(-1);
  return font ? { ...process.env, FONTCONFIG_FILE: font.config } : undefined;
}
function xml(path: string) {
  return path
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
/** Trusted local font files only. The callback must await its shaping work. */
export async function register_font<T>(
  font_file: string,
  body: () => T | Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  signal?.throwIfAborted();
  const parent = current();
  if (parent.length >= 16)
    throw new RangeError("Font registration nesting exceeds 16");
  const path = resolve(font_file);
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  let data: Buffer;
  try {
    const info = await file.stat();
    if (!info.isFile() || !info.size || info.size > 32 * 1024 * 1024)
      throw new RangeError("Expected a regular font file up to 32 MiB");
    data = Buffer.alloc(info.size);
    for (let offset = 0; offset < data.length;) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(
        data,
        offset,
        data.length - offset,
        offset,
      );
      if (!bytesRead) throw new Error("Font file truncated while reading");
      offset += bytesRead;
    }
  } finally {
    await file.close();
  }
  const directory = await mkdtemp(join(resolve(tmpdir()), "manimts-font-"));
  const font = {
    directory,
    config: join(directory, "fonts.conf"),
    active: true,
    digest: createHash("sha256").update(data).digest("hex"),
  };
  try {
    const target = join(directory, "registered.font");
    await writeFile(target, data, { signal, mode: 0o600 });
    const result = await execute("fc-scan", ["--format=%{family}", target], {
      signal,
      timeout: 10000,
      maxBuffer: 65536,
      killSignal: "SIGKILL",
    });
    if (!result.stdout.trim())
      throw new TypeError("Fontconfig did not recognize the font");
    const fonts = [...parent, font];
    const config =
      "<fontconfig>" +
      fonts.map((f) => "<dir>" + xml(f.directory) + "</dir>").join("") +
      "<cachedir>" +
      xml(join(directory, "cache")) +
      "</cachedir>" +
      "<include>/etc/fonts/fonts.conf</include></fontconfig>";
    await writeFile(font.config, config, { signal, mode: 0o600 });
    signal?.throwIfAborted();
    return await scopes.run(fonts, body);
  } finally {
    font.active = false;
    await rm(directory, { recursive: true, force: true });
  }
}
