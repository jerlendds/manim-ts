import type { TextureKey } from "./renderer/texture-page.js";
import { readFile, access } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, join, isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Browser } from "playwright-core";
import { packFrame, type Input, type ClientOptions } from "./cli-client.js";
import { EndScene, type Scene, type Presentation } from "./scene/scene.js";
import { type Frame } from "./camera/camera.js";
import { pixel_coords_to_space_coords } from "./preview.js";
import { Keys } from "./event-keys.js";

const origin = "https://manim.invalid";
async function systemChromium() {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const path = join(dir, "chromium");
    try {
      await access(path, constants.X_OK);
      return path;
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        ["ENOENT", "EACCES", "ENOTDIR"].some((code) => code === error.code)
      ))
        throw error;
    }
  }
  throw new Error("Chromium not found. Set CHROMIUM or pass --chromium PATH.");
}
export async function launchBrowser(options: {
  preview: boolean;
  fullScreen: boolean;
  position?: readonly [number, number];
  size?: readonly [number, number];
  executablePath?: string;
}) {
  const { chromium } = await import("playwright-core");
  return chromium.launch({
    executablePath:
      options.executablePath ??
      process.env.CHROMIUM ??
      (await systemChromium()),
    headless: !options.preview,
    chromiumSandbox: true,
    args: options.preview
      ? [
          ...(options.position
            ? ["--window-position=" + options.position.join(",")]
            : []),
          ...(options.size ? ["--window-size=" + options.size.join(",")] : []),
          ...(options.fullScreen ? ["--start-fullscreen"] : []),
        ]
      : [],
  });
}
function dispatch(scene: Scene, event: Input, pressed: Set<number>) {
  if (event.kind === "key") {
    const { symbol, mods, down } = event;
    if (down) {
      pressed.add(symbol);
      scene.on_key_press(symbol, mods);
      if (symbol === Keys.ESCAPE) scene.quit_interaction = true;
    } else {
      pressed.delete(symbol);
      scene.on_key_release(symbol, mods);
    }
    return;
  }
  const { x, y, dx, dy, button, mods } = event;
  const point = pixel_coords_to_space_coords(scene, 1, 1, x, y);
  const delta = pixel_coords_to_space_coords(scene, 1, 1, dx, dy, true);
  switch (event.kind) {
    case "move":
      if (button) scene.on_mouse_drag(point, delta, button, mods);
      else scene.on_mouse_motion(point, delta);
      break;
    case "down":
      scene.on_mouse_press(point, button, mods);
      break;
    case "up":
      scene.on_mouse_release(point, button, mods);
      break;
    case "scroll":
      scene.on_mouse_scroll(point, delta, dx, dy);
      break;
  }
}
export async function withBrowserRenderer(
  browser: Browser,
  scene: Scene,
  options: ClientOptions,
  signal: AbortSignal,
  body: (
    host: Presentation & {
      renderer: { render(frame: Frame): void; read(): Promise<Uint8Array> };
    },
  ) => Promise<void>,
) {
  signal.throwIfAborted();
  const page = await browser.newPage({
    viewport: options.preview
      ? null
      : { width: options.width, height: options.height },
    serviceWorkers: "block",
  });
  const stop = () => {
    void page.close({ runBeforeUnload: false });
  };
  signal.addEventListener("abort", stop, { once: true });
  const pressed = new Set<number>();
  let input: Buffer | undefined, pixels: Buffer | undefined;
  try {
    signal.throwIfAborted();
    // No listening port. Intercept only this synthetic origin, and never expose
    // the working directory, scene file or arbitrary filesystem paths to Chromium.
    await page.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/")
        return route.fulfill({
          contentType: "text/html",
          body: "<!doctype html><title>ManimTS preview</title><body></body>",
        });
      if (url.pathname === "/input" && input)
        return route.fulfill({
          contentType: "application/octet-stream",
          body: input,
        });
      if (url.pathname === "/pixels" && request.method() === "POST") {
        const bytes = request.postDataBuffer();
        if (!bytes || bytes.length !== options.width * options.height * 4)
          return route.fulfill({ status: 400 });
        pixels = bytes;
        return route.fulfill({ status: 204 });
      }
      if (!/^\/(?:[a-z_]+\/)*[a-z0-9-]+\.js$/.test(url.pathname))
        return route.fulfill({ status: 404 });
      try {
        const file = await readFile(
          new URL("." + url.pathname, import.meta.url),
        );
        return route.fulfill({ body: file, contentType: "text/javascript" });
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        )
          return route.fulfill({ status: 404 });
        throw error;
      }
    });
    await page.goto(origin + "/");
    if (options.preview) scene.on_show?.();
    const client = await page.evaluateHandle(
      async ({ options, url }) => {
        const module: typeof import("./cli-client.js") = await import(url);
        return module.start(options);
      },
      { options, url: origin + "/cli-client.js" },
    );
    let resident = new Map<TextureKey, number>();
    let last: Frame | undefined;
    let tail = Promise.resolve();
    let pending = 0;
    function submit(frame: Frame | undefined, read: boolean) {
      if (pending >= 2)
        throw new Error("Await readback before submitting more frames");
      pending++;
      const result = tail
        .then(async () => {
          signal.throwIfAborted();
          if (page.isClosed()) {
            if (options.preview) throw new EndScene();
            throw new Error("GPU page closed before readback");
          }
          const next = new Map<TextureKey, number>();
          const chunks: Uint8Array[] = [];
          let size = 0;
          const packet =
            frame &&
            packFrame(
              frame,
              (data) => {
                const start = size;
                size += data.byteLength;
                if (size > 256 * 1024 * 1024)
                  throw new RangeError(
                    "CLI transport exceeds 256 MiB per frame",
                  );
                chunks.push(data);
                return [start, data.byteLength];
              },
              resident,
              next,
            );
          input = Buffer.concat(chunks, size);
          pixels = undefined;
          try {
            const events = await client.evaluate(
              (gpu, args) => gpu.draw(args.packet, args.read),
              { packet, read },
            );
            if (packet) resident = next;
            for (const e of events) dispatch(scene, e, pressed);
            if (read && !pixels) throw new Error("Missing GPU readback");
            return pixels;
          } catch (error) {
            signal.throwIfAborted();
            if (options.preview && page.isClosed()) throw new EndScene();
            throw error;
          } finally {
            input = undefined;
            pixels = undefined;
          }
        })
        .finally(() => {
          pending--;
        });
      // Keep the queue available for cleanup after a failed submission.
      // Its original promise is returned to the caller with the actual error.
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    }
    const renderer = {
      render(frame: Frame) {
        last = frame;
      },
      async read() {
        if (!last) throw new Error("No rendered frame");
        const bytes = await submit(last, true);
        if (!bytes) throw new Error("Readback failed");
        return bytes;
      },
    };
    let deadline = performance.now();
    try {
      await body({
        renderer,
        get closed() {
          return page.isClosed() || signal.aborted;
        },
        note(message) {
          console.info(message);
        },
        async present(frame) {
          deadline += 1000 / scene.fps;
          const dt = deadline - performance.now();
          if (dt > 0) await delay(dt, undefined, { signal });
          else if (dt < -250) deadline = performance.now();
          await submit(frame, false);
        },
      });
    } finally {
      await tail;
      if (!page.isClosed()) await client.evaluate((gpu) => gpu.dispose());
    }
  } finally {
    signal.removeEventListener("abort", stop);
    if (!page.isClosed()) await page.close();
    for (const key of pressed) scene.on_key_release(key, 0);
    if (options.preview) scene.on_close?.();
  }
}
