/** Node-only bootstrap for RaTeX WASM and its bundled KaTeX TrueType fonts. */
import { readFile } from "node:fs/promises";
import { initRatex, type RatexWasmModule } from "ratex-wasm";
import { RatexEngine } from "./ratex.js";

/** Resolve assets relative to the installed package, not the working directory. */
function packageAsset(relativePath: string): URL {
  return new URL(relativePath, import.meta.resolve("ratex-wasm"));
}

async function initNodeRatex(): Promise<void> {
  await initRatex(async (): Promise<RatexWasmModule> => {
    const wasmPackage = await import(packageAsset("../pkg/ratex_wasm.js").href);
    const bytes = await readFile(packageAsset("../pkg/ratex_wasm_bg.wasm"));
    wasmPackage.initSync({ module: bytes });
    return wasmPackage;
  });
}

/** No browser, Canvas, CSS or TeX toolchain required. */
export function createNodeRatexEngine(): RatexEngine {
  return new RatexEngine(async (font) => {
    if (!/^(?:AMS|Caligraphic|Fraktur|Main|Math|SansSerif|Script|Size[1-4]|Typewriter)-(?:Regular|Bold|Italic|BoldItalic)$/.test(font))
      throw new RangeError("No bundled TrueType font for RaTeX family: " + font);
    return readFile(packageAsset("../fonts/KaTeX_" + font + ".ttf"));
  }, initNodeRatex);
}
