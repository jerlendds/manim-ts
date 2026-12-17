import { nearestEven } from "./rounding.js";
import { pangoEnvironment } from "../mobject/svg/font-scope.js";
export { register_font } from "../mobject/svg/font-scope.js";
import { FRAME_WIDTH, DEFAULT_PIXEL_WIDTH } from "../constants.js";
import { writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { mkdtemp, rm, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { get_svg_content_height } from "../mobject/svg/svg.js";
import { markupCommand, markupBody } from "../mobject/svg/markup.js";
import type {
  MarkupLayout,
  MarkupSVGProvider,
  TextOutlineProvider,
} from "../mobject/svg/text.js";

const run = promisify(execFile);
async function shapeMarkup(
  dir: string,
  source: string,
  file: string,
  layout?: MarkupLayout,
  signal?: AbortSignal,
) {
  if (Buffer.byteLength(source) > 120000)
    throw new RangeError("Pango markup budget exceeded");
  const path = join(dir, file);
  await run(
    "pango-view",
    [
      "-q",
      "--margin=0",
      "--hinting=none",
      "--hint-metrics=off",
      "--subpixel-positions",
      ...(file === "zero.svg" || !layout
        ? []
        : [
            ...(layout.alignment === "left"
              ? []
              : ["--align=" + layout.alignment]),
            ...(layout.indent ? ["--indent=" + Math.round(layout.indent)] : []),
            ...(layout.justify ? ["--justify"] : []),
            ...(layout.line_width == null
              ? []
              : [
                  "--width=" +
                    Math.round(
                      (layout.line_width / FRAME_WIDTH) * DEFAULT_PIXEL_WIDTH,
                    ),
                ]),
          ]),
      "--markup",
      "--text=" + source,
      "--output=" + path,
    ],
    {
      env: pangoEnvironment(),
      signal,
      timeout: 10000,
      killSignal: "SIGKILL",
      maxBuffer: 65536,
    },
  );
  if ((await stat(path)).size > 4194304)
    throw new RangeError("Pango SVG budget exceeded");
  return readFile(path, { encoding: "utf8", signal });
}

/** Shape caller-supplied Pango markup, without adding a second style wrapper. */
export const markup_to_svg: MarkupSVGProvider = async (
  content,
  layout,
  signal,
) => {
  signal?.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), "manimts-"));
  try {
    return await shapeMarkup(dir, content, "glyphs.svg", layout, signal);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};
/** Local adapter for trusted installed fonts. Cairo SVG uses 72dpi; ManimPango uses 96. */
export const pangoOutlines: TextOutlineProvider = async (
  text,
  style,
  signal,
) => {
  signal?.throwIfAborted();
  const {
    font,
    font_size,
    weight,
    slant,
    line_spacing_height,
    disable_ligatures,
  } = style;
  if (
    text.length > 8192 ||
    font.length > 256 ||
    font_size > 1024 ||
    font_size < 1 / 1024 ||
    line_spacing_height > 100
  )
    throw new RangeError("Pango layout budget exceeded");
  const size = Math.round((nearestEven(font_size * 1024) * 4) / 3);
  const createMarkup = (labelled: boolean) => {
    const attributes = {
      foreground: style.base_color ?? "#FFFFFF",
      font_family: font,
      font_style: slant,
      font_weight: weight,
      font_size: String(size),
      line_height: String((1 + line_spacing_height) * 0.6),
      ...(disable_ligatures
        ? { font_features: "liga=0,dlig=0,clig=0,hlig=0" }
        : {}),
      ...style.runs[0],
    };
    return (
      markupCommand(attributes, false, labelled ? "#000000" : null) +
      markupBody(text, style.labelled_spans, style.runs, labelled) +
      "</span>"
    );
  };
  const markup = createMarkup(true);
  if (Buffer.byteLength(markup) > 120000)
    throw new RangeError("Pango markup budget exceeded");
  const dir = await mkdtemp(join(tmpdir(), "manimts-"));
  const shape = (source: string, file: string) =>
    shapeMarkup(dir, source, file, style.layout, signal);
  try {
    const reference = await shape(
      '<span font_size="65536">0</span>',
      "zero.svg",
    );
    const reference_height = get_svg_content_height(reference);
    const svg_string = await shape(markup, "glyphs.svg");
    if (style.use_labelled_svg !== false)
      return { reference_height, svg_string };
    return {
      reference_height,
      svg_string,
      painted_svg_string: await shape(createMarkup(false), "painted.svg"),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
};

/** Optional local Pygments adapter, never evaluates the source. */
export async function pygmentsMarkup(
  source: string,
  language = "python",
  style = "monokai",
  signal?: AbortSignal,
) {
  if (
    ![language, style].every(
      (v) => /^[a-zA-Z0-9_+#.-]{1,64}$/.test(v) && !v.startsWith("-"),
    )
  )
    throw new TypeError("Invalid lexer or style");
  if (Buffer.byteLength(source) > 131072)
    throw new RangeError("Code input exceeds 128 KiB");
  signal?.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), "manimts-code-"));
  try {
    const path = join(dir, "source");
    await writeFile(path, source, { signal, mode: 0o600 });
    const { stdout } = await run(
      "pygmentize",
      [
        "-l",
        language,
        "-f",
        "pango",
        "-O",
        "style=" + style + ",encoding=utf-8",
        path,
      ],
      {
        signal,
        timeout: 10000,
        maxBuffer: 1048576,
        killSignal: "SIGKILL",
        cwd: dir,
      },
    );
    return stdout;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
