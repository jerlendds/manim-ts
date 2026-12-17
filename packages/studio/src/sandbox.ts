// Bundled separately: this module runs only inside the opaque-origin frame.
import type { Scene, Renderer } from "manim-ts";
import type { Backend } from "./index.js";

type Engine = typeof import("manim-ts");

interface Request {
  code: string;
  engine: string;
  backend: Backend;
  width: number;
  height: number;
  fps: number;
}

function sceneConstructor(
  value: unknown,
  engine: Engine,
): value is new (camera: InstanceType<Engine["Camera"]>, fps: number) => Scene {
  return typeof value === "function" && value.prototype instanceof engine.Scene;
}

function receive(event: MessageEvent<Request>) {
  if (event.source !== parent || !event.ports[0]) return;
  const port = event.ports[0];
  removeEventListener("message", receive);
  const { code, engine, backend, width, height, fps } = event.data;
  const urls: string[] = [];

  function moduleUrl(text: string) {
    const url = URL.createObjectURL(
      new Blob([text], { type: "text/javascript" }),
    );
    urls.push(url);
    return url;
  }

  let preview: ReturnType<Engine["attachPreview"]> | undefined;
  let renderer: Renderer | undefined, scene: Scene | undefined;
  let stopped = false;

  function dispose() {
    if (stopped) return;
    stopped = true;
    try {
      preview?.dispose();
    } finally {
      try {
        for (const obj of scene?.mobjects ?? []) obj.detach_events();
      } finally {
        renderer?.dispose();
        urls.forEach((url) => URL.revokeObjectURL(url));
        port.close();
      }
    }
  }

  function fail(error: unknown) {
    if (stopped) return;
    port.postMessage({
      kind: "error",
      message: error instanceof Error ? error.message : String(error),
    });
    dispose();
  }

  addEventListener("pagehide", dispose, { once: true });
  addEventListener("error", (event) => fail(event.error ?? event.message));
  addEventListener("unhandledrejection", (event) => fail(event.reason));
  port.onmessage = dispose;

  async function start() {
    const entry = moduleUrl(engine);
    const map = document.createElement("script");
    map.type = "importmap";
    map.textContent = JSON.stringify({ imports: { "manim-ts": entry } });
    document.head.append(map);
    const api: Engine = await import(entry);
    const user: { default?: unknown } = await import(moduleUrl(code));
    if (stopped) return;
    const Lesson = user.default;
    if (!sceneConstructor(Lesson, api))
      throw new TypeError(
        "Default-export a class extending Scene or ThreeDScene.",
      );
    const Camera =
      Lesson.prototype instanceof api.ThreeDScene
        ? api.ThreeDCamera
        : api.Camera;
    scene = new Lesson(new Camera(width, height), fps);
    if (
      scene.camera.width !== width ||
      scene.camera.height !== height ||
      scene.fps !== fps
    )
      throw new Error("Forward the Studio camera and frame rate to super().");
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.setAttribute("aria-label", "Manim scene preview");
    document.body.append(canvas);
    const result = await api.createRenderer(canvas, backend, {
      samples: scene.camera.samples,
    });
    if (stopped) {
      result.dispose();
      return;
    }
    renderer = result;
    preview = api.attachPreview(canvas, scene, result);
    port.postMessage({ kind: "playing" });
    await preview.run({ linger: false });
    if (!stopped) port.postMessage({ kind: "ready" });
  }

  void start().catch(fail);
}
addEventListener("message", receive);
