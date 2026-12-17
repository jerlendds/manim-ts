import { createStudio, type Studio, type StudioOptions } from "./index.js";

/** Bind an existing editor without changing its attributes or injecting styles. */
export function bindEditor(studio: Studio, editor: HTMLTextAreaElement) {
  const input = () => studio.setSource(editor.value);
  const keydown = (event: KeyboardEvent) => {
    if (
      !event.isComposing &&
      event.key === "Enter" &&
      (event.ctrlKey || event.metaKey)
    ) {
      event.preventDefault();
      void studio.run();
    }
  };
  const unsubscribe = studio.subscribe(({ source }) => {
    if (editor.value !== source) editor.value = source;
  });
  editor.addEventListener("input", input);
  editor.addEventListener("keydown", keydown);
  return () => {
    unsubscribe();
    editor.removeEventListener("input", input);
    editor.removeEventListener("keydown", keydown);
  };
}

/** Optional DOM adapter. No framework, global styles or document-level shortcuts. */
export function mountStudio(
  container: HTMLElement,
  options: StudioOptions = {},
) {
  const studio = createStudio(options);
  const doc = container.ownerDocument;
  const root = doc.createElement("section");
  root.className = "manim-studio";
  root.style.setProperty(
    "--studio-aspect",
    (options.width ?? 960) + " / " + (options.height ?? 540),
  );
  root.setAttribute("aria-label", "Manim TypeScript studio");
  const controls = doc.createElement("div");
  controls.className = "manim-studio__controls";
  const run = doc.createElement("button"),
    stop = doc.createElement("button");
  run.type = stop.type = "button";
  run.textContent = "Run";
  run.title = "Run (Ctrl or Command + Enter)";
  stop.textContent = "Stop";
  const select = doc.createElement("select");
  select.setAttribute("aria-label", "Rendering backend");
  for (const [name, id] of [
    ["WebGL 2", "webgl2"],
    ["WebGPU", "webgpu"],
  ] as const) {
    const item = doc.createElement("option");
    item.value = id;
    item.textContent = name;
    select.append(item);
  }
  const status = doc.createElement("output");
  status.setAttribute("aria-live", "polite");
  const editor = doc.createElement("textarea");
  editor.spellcheck = false;
  editor.autocapitalize = "off";
  editor.autocomplete = "off";
  editor.setAttribute("aria-label", "TypeScript scene source");
  editor.rows = 18;
  editor.cols = 60;
  const preview = doc.createElement("div");
  preview.className = "manim-studio__preview";
  controls.append(run, stop, select, status);
  root.append(controls, editor, preview);
  container.append(root);
  const detach = studio.attachPreview(preview);
  const unbind = bindEditor(studio, editor);
  const unsubscribe = studio.subscribe((state) => {
    select.value = state.backend;
    root.dataset.status = state.status;
    status.textContent = state.diagnostics.length
      ? state.diagnostics
          .map((d) =>
            d.line ? `${d.line}:${d.column} ${d.message}` : d.message,
          )
          .join("\n")
      : state.status;
  });
  run.onclick = () => void studio.run();
  stop.onclick = studio.stop;
  select.onchange = () => {
    if (select.value === "webgl2" || select.value === "webgpu") {
      studio.setBackend(select.value);
      void studio.run();
    }
  };
  void studio.run();
  return {
    studio,
    root,
    editor,
    preview,
    dispose() {
      run.onclick = stop.onclick = select.onchange = null;
      unsubscribe();
      unbind();
      detach();
      studio.dispose();
      root.remove();
    },
  };
}
