export type Backend = "webgl2" | "webgpu";

export type Status =
  | "idle"
  | "compiling"
  | "starting"
  | "playing"
  | "ready"
  | "error"
  | "disposed";

export interface Diagnostic {
  message: string;
  line?: number;
  column?: number;
}

export interface StudioState {
  readonly source: string;
  readonly backend: Backend;
  readonly status: Status;
  readonly diagnostics: readonly Diagnostic[];
}

export interface StudioOptions {
  source?: string;
  backend?: Backend;
  width?: number;
  height?: number;
  fps?: number;
  /** Delay between the last edit and the next preview. false for manual mode. */
  debounce?: number | false;
}

export const starterSource = `import { Scene, Circle, Square, ShowCreation, Transform, BLUE, YELLOW } from "manim-ts";

export default class Lesson extends Scene {
  async construct() {
    const radius: number = 1.8;
    const ring = new Circle({ radius, stroke_color: BLUE, stroke_width: 6 });
    await this.play_async(new ShowCreation(ring));
    const square = new Square({ side_length: 3.2, stroke_color: YELLOW });
    await this.play_async(new Transform(ring, square, { run_time: 1.5 }));
  }
}`;

export async function compileScene(source: string) {
  const { compile } = await import("./compile.js");
  return compile(source);
}

function backendName(value: Backend) {
  if (value !== "webgl2" && value !== "webgpu")
    throw new TypeError("Expected webgl2 or webgpu");
  return value;
}

export function createStudio(options: StudioOptions = {}) {
  const { width = 960, height = 540, fps = 30, debounce = 350 } = options;
  if (
    ![width, height].every(
      (n) => Number.isSafeInteger(n) && n > 0 && n <= 8192,
    ) ||
    width * height > 16777216
  )
    throw new RangeError("Invalid Studio preview dimensions");
  if (!(Number.isFinite(fps) && fps > 0 && fps <= 240))
    throw new RangeError("Invalid Studio frame rate");
  if (
    debounce !== false &&
    (!Number.isFinite(debounce) || debounce < 0 || debounce > 60000)
  )
    throw new RangeError("Invalid Studio debounce");
  let state: StudioState = Object.freeze({
    source: options.source ?? starterSource,
    backend: backendName(options.backend ?? "webgl2"),
    status: "idle",
    diagnostics: [],
  });
  const listeners = new Set<(state: StudioState) => void>();
  let host: HTMLElement | undefined;
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let release: (() => void) | undefined;

  function emit(next: Partial<StudioState>) {
    state = Object.freeze({ ...state, ...next });
    for (const listener of listeners) listener(state);
  }

  function active() {
    if (state.status === "disposed") throw new Error("Studio disposed");
  }

  function reset() {
    revision++;
    clearTimeout(timer);
    release?.();
    release = undefined;
  }

  function stop() {
    if (state.status === "disposed") return;
    reset();
    emit({ status: "idle", diagnostics: [] });
  }

  function edit(change: Partial<StudioState>) {
    active();
    if (state.status === "compiling" || state.status === "starting") reset();
    else {
      revision++;
      clearTimeout(timer);
    }
    const id = revision;
    emit({ ...change, status: "idle", diagnostics: [] });
    if (debounce !== false && host && id === revision)
      timer = setTimeout(() => void run(), debounce);
  }

  function fail(message: string) {
    reset();
    emit({ status: "error", diagnostics: [{ message }] });
  }

  async function run() {
    active();
    reset();
    const id = revision,
      container = host,
      { source, backend } = state;
    if (!container) {
      fail("Attach a preview container before running.");
      return;
    }
    emit({ status: "compiling", diagnostics: [] });
    try {
      const { code, diagnostics } = await compileScene(source);
      if (id !== revision) return;
      if (diagnostics.length) {
        emit({ status: "error", diagnostics });
        return;
      }
      const { engine, page } = await import("./payload.js");
      if (id !== revision) return;
      const frame = container.ownerDocument.createElement("iframe");
      frame.title = "Manim TypeScript preview";
      frame.sandbox.add("allow-scripts");
      frame.width = String(width);
      frame.height = String(height);
      frame.setAttribute("data-manim-preview", "");
      frame.referrerPolicy = "no-referrer";
      const { port1, port2 } = new MessageChannel();
      const deadline = setTimeout(() => {
        if (id === revision)
          fail("Preview did not start. Check iframe, CSP and GPU permissions.");
      }, 20000);
      release = () => {
        clearTimeout(deadline);
        port1.onmessage = null;
        port1.postMessage("dispose");
        port1.close();
        port2.close();
        frame.remove();
      };
      port1.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (
          id !== revision ||
          !data ||
          typeof data !== "object" ||
          !("kind" in data)
        )
          return;
        if (
          data.kind === "error" &&
          "message" in data &&
          typeof data.message === "string"
        ) {
          fail(data.message);
        } else if (data.kind === "playing" || data.kind === "ready") {
          clearTimeout(deadline);
          emit({ status: data.kind });
        }
      };
      frame.addEventListener(
        "load",
        () => {
          if (id !== revision) return;
          // Sandboxed documents have an opaque origin. The transferred port is
          // unique to this run; the host doesn't listen to window messages.
          frame.contentWindow?.postMessage(
            { engine, code, backend, width, height, fps },
            "*",
            [port2],
          );
        },
        { once: true },
      );
      frame.srcdoc = page;
      container.append(frame);
      emit({ status: "starting" });
    } catch (error) {
      if (id === revision)
        fail(error instanceof Error ? error.message : String(error));
    }
  }

  return {
    get state() {
      return state;
    },
    subscribe(listener: (state: StudioState) => void) {
      active();
      listeners.add(listener);
      listener(state);
      return () => {
        listeners.delete(listener);
      };
    },
    setSource(source: string) {
      if (source !== state.source) edit({ source });
    },
    setBackend(backend: Backend) {
      if (backend !== state.backend) edit({ backend: backendName(backend) });
    },
    attachPreview(container: HTMLElement) {
      active();
      if (host) throw new Error("Detach the current Studio preview first");
      host = container;
      return () => {
        if (host !== container) return;
        host = undefined;
        stop();
      };
    },
    run,
    stop,
    dispose() {
      if (state.status === "disposed") return;
      reset();
      host = undefined;
      emit({ status: "disposed" });
      listeners.clear();
    },
  };
}

export type Studio = ReturnType<typeof createStudio>;
export { bindEditor, mountStudio } from "./ui.js";
