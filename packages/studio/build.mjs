// The preview resolves its own copy of manim-ts.
import { build } from "esbuild";
import { readdir, unlink } from "node:fs/promises";
import { join } from "node:path";

async function source(entry, format) {
  const result = await build({
    ...browser,
    keepNames: true,
    entryPoints: [entry],
    format,
    write: false,
  });
  return result.outputFiles[0].text;
}

const browser = {
  platform: "browser",
  target: "es2022",
  bundle: true,
  minify: true,
  legalComments: "inline",
};
const [engine, bootstrap] = await Promise.all([
  source("manim-ts", "esm"),
  source("src/sandbox.ts", "iife"),
]);

const { metafile } = await build({
  ...browser,
  metafile: true,
  entryPoints: ["src/index.ts"],
  format: "esm",
  splitting: true,
  outdir: "dist",
  chunkNames: "[name]-[hash]",
  define: {
    ENGINE_SOURCE: JSON.stringify(engine),
    SANDBOX_SOURCE: JSON.stringify(bootstrap),
  },
});

// Do not ship compiler or engine chunks on incremental builds.
const outputs = new Set(
  Object.keys(metafile.outputs).map((path) => path.split("/").pop()),
);

for (const name of await readdir("dist")) {
  if (
    /^(?:chunk|compile|payload)-[A-Z0-9]{8}\.js$/.test(name) &&
    !outputs.has(name)
  )
    await unlink(join("dist", name));
}
