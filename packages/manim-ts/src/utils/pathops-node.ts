// Node-only loader. Supplying binary bytes avoids fetch(file://...) in Emscripten.
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { installPathOps } from "../mobject/boolean-ops.js";
const require = createRequire(import.meta.url);
let pending: Promise<void> | undefined;
async function load() {
  const init: unknown = require("pathkit-wasm");
  if (typeof init !== "function") throw new TypeError("Expected PathKitInit");
  const wasmBinary = await readFile(
    require.resolve("pathkit-wasm/bin/pathkit.wasm"),
  );
  installPathOps(await init({ wasmBinary }));
}
export function loadPathOps() {
  pending ??= load().catch((error: unknown) => {
    pending = undefined;
    throw error;
  });
  return pending;
}
