import {
  TexturePage,
  type TextureKey,
  layersOf,
} from "./renderer/texture-page.js";
// Browser half of the CLI. Payloads are generated only by the paired Node host.
// No scene or user filesystem access is granted to this page.
import { RasterImage } from "./mobject/types/image.js";
import { createRenderer } from "./renderer/renderer.js";
import type { Frame, DrawCommand } from "./camera/camera.js";
import { Mods, to_key } from "./event-keys.js";
type Ref = readonly [number, number];
interface ImageRef {
  width: number;
  height: number;
  bytes: Ref;
}
type Asset = { previous: number } | { layers: ImageRef[]; array: boolean };
export function packFrame(
  frame: Frame,
  put: (data: Uint8Array) => Ref,
  previous: ReadonlyMap<TextureKey, number>,
  next: Map<TextureKey, number>,
) {
  // Indices refer to the immediately preceding acknowledged frame, never to
  // global files or object addresses. An omitted resource expires on both ends.
  const assets: Asset[] = [];
  function asset(key: TextureKey) {
    const index = next.get(key);
    if (index !== undefined) return index;
    const id = assets.length;
    const prev = previous.get(key);
    assets.push(
      prev === undefined
        ? {
            layers: layersOf(key).map(image),
            array: key instanceof TexturePage,
          }
        : { previous: prev },
    );
    next.set(key, id);
    return id;
  }
  const floats = (v: Float32Array) =>
    put(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
  const image = (img: RasterImage): ImageRef => ({
    width: img.width,
    height: img.height,
    bytes: put(img.pixels()),
  });
  const commands = frame.commands?.map((cmd) => {
    switch (cmd.kind) {
      case "dots":
        return cmd;
      case "surface":
        return { ...cmd, triangles: floats(cmd.triangles) };
      case "vector":
        return {
          ...cmd,
          fill: floats(cmd.fill),
          border: floats(cmd.border),
          stroke: floats(cmd.stroke),
        };
      case "fractal":
        return { ...cmd, data: floats(cmd.data) };
      case "texture":
        return {
          ...cmd,
          triangles: floats(cmd.triangles),
          image: asset(cmd.stack?.page ?? cmd.image),
          stack: cmd.stack?.layer,
          dark_image: cmd.dark_image && asset(cmd.dark_image),
          clipPlanes: cmd.clipPlanes && floats(cmd.clipPlanes),
        };
    }
  });
  return {
    ...frame,
    assets,
    commands,
    dots: floats(frame.dots),
    dotClip: frame.dotClip && floats(frame.dotClip),
    dotLighting: frame.dotLighting && floats(frame.dotLighting),
  };
}
type Packet = ReturnType<typeof packFrame>;
function unpack(
  packet: Packet,
  data: ArrayBuffer,
  previous: readonly TextureKey[],
) {
  const floats = ([offset, length]: Ref) =>
    new Float32Array(data, offset, length / 4);
  const image = ({ width, height, bytes }: ImageRef) =>
    new RasterImage(width, height, new Uint8Array(data, ...bytes));
  const assets = packet.assets.map((asset): TextureKey => {
    if ("previous" in asset) {
      const old = previous[asset.previous];
      if (!old) throw new Error("Missing resident CLI texture");
      return old;
    }
    if (asset.array) return new TexturePage(asset.layers.map(image));
    const first = asset.layers[0];
    if (!first || asset.layers.length !== 1)
      throw new Error("Invalid CLI image");
    return image(first);
  });
  function raster(id: number) {
    const result = assets[id];
    if (!(result instanceof RasterImage))
      throw new TypeError("Expected single CLI image");
    return result;
  }
  const commands = packet.commands?.map((cmd): DrawCommand => {
    switch (cmd.kind) {
      case "dots":
        return cmd;
      case "surface":
        return { ...cmd, triangles: floats(cmd.triangles) };
      case "vector":
        return {
          ...cmd,
          fill: floats(cmd.fill),
          border: floats(cmd.border),
          stroke: floats(cmd.stroke),
        };
      case "fractal":
        return { ...cmd, data: floats(cmd.data) };
      case "texture": {
        const source = assets[cmd.image];
        const stack =
          source instanceof TexturePage && cmd.stack !== undefined
            ? { page: source, layer: cmd.stack }
            : undefined;
        return {
          ...cmd,
          stack,
          triangles: floats(cmd.triangles),
          image: stack ? stack.page.at(stack.layer) : raster(cmd.image),
          dark_image:
            cmd.dark_image === undefined ? undefined : raster(cmd.dark_image),
          clipPlanes: cmd.clipPlanes && floats(cmd.clipPlanes),
        };
      }
    }
  });
  const frame: Frame = {
    width: packet.width,
    height: packet.height,
    background: packet.background,
    bundle_draws: packet.bundle_draws,
    samples: packet.samples,
    commands,
    dots: floats(packet.dots),
    dotClip: packet.dotClip && floats(packet.dotClip),
    dotLighting: packet.dotLighting && floats(packet.dotLighting),
  };
  return { frame, assets };
}
export type Input =
  | { kind: "key"; down: boolean; symbol: number; mods: number }
  | {
      kind: "move" | "down" | "up" | "scroll";
      x: number;
      y: number;
      dx: number;
      dy: number;
      button: number;
      mods: number;
    };
export interface ClientOptions {
  backend: "webgl2" | "webgpu";
  samples: 0 | 1 | 4;
  width: number;
  height: number;
  preview: boolean;
}
export async function start(options: ClientOptions) {
  const canvas = document.createElement("canvas");
  canvas.width = options.width;
  canvas.height = options.height;
  canvas.style.cssText =
    "width:min(100vw,calc(100vh * " +
    options.width +
    " / " +
    options.height +
    "));touch-action:none";
  document.body.style.cssText =
    "margin:0;background:black;display:grid;place-items:center;height:100vh";
  document.body.append(canvas);
  const renderer = await createRenderer(canvas, options.backend, {
    samples: options.samples,
  });
  let resident: TextureKey[] = [];
  const events: Input[] = [];
  const mods = (e: KeyboardEvent | MouseEvent) =>
    (e.shiftKey ? Mods.SHIFT : 0) |
    (e.metaKey ? Mods.CMD : 0) |
    (e.ctrlKey ? Mods.CTRL : 0) |
    (e.altKey ? Mods.ALT : 0);
  function send(e: Input) {
    if (events.length >= 4096)
      throw new RangeError("Preview event queue exceeded");
    events.push(e);
  }
  if (options.preview) {
    const keys = new Set<number>();
    const key = (e: KeyboardEvent) => {
      const symbol = to_key(e.key);
      if (symbol === undefined) return;
      e.preventDefault();
      const down = e.type === "keydown";
      if (down) keys.add(symbol);
      else keys.delete(symbol);
      send({ kind: "key", down, symbol, mods: mods(e) });
    };
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", key);
    window.addEventListener("blur", () => {
      for (const symbol of keys)
        send({ kind: "key", down: false, symbol, mods: 0 });
      keys.clear();
    });
    let prevX = 0,
      prevY = 0;
    function pointer(
      e: PointerEvent | WheelEvent,
      kind: "down" | "up" | "move" | "scroll",
    ) {
      const rect = canvas.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width,
        y = (rect.bottom - e.clientY) / rect.height;
      const unit =
        e instanceof WheelEvent
          ? (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1) / 100
          : 0;
      const dx = e instanceof WheelEvent ? e.deltaX * unit : x - prevX,
        dy = e instanceof WheelEvent ? e.deltaY * unit : y - prevY;
      prevX = x;
      prevY = y;
      send({
        kind,
        x,
        y,
        dx,
        dy,
        button: kind === "move" ? e.buttons : e.button + 1,
        mods: mods(e),
      });
    }
    canvas.onpointerdown = (e) => {
      canvas.setPointerCapture(e.pointerId);
      pointer(e, "down");
    };
    canvas.onpointerup = (e) => pointer(e, "up");
    canvas.onpointercancel = (e) => pointer(e, "up");
    canvas.onpointermove = (e) => pointer(e, "move");
    canvas.onwheel = (e) => {
      e.preventDefault();
      pointer(e, "scroll");
    };
  }
  return {
    async draw(packet: Packet | undefined, read: boolean) {
      if (packet) {
        const input = await fetch("/input", { cache: "no-store" });
        if (!input.ok) throw new Error("Frame transfer failed");
        const { frame, assets } = unpack(
          packet,
          await input.arrayBuffer(),
          resident,
        );
        renderer.render(frame);
        if (read) {
          const result = await fetch("/pixels", {
            method: "POST",
            body: new Blob([new Uint8Array(await renderer.read())]),
          });
          if (!result.ok) throw new Error("Pixel transfer failed");
        }
        resident = assets;
      }
      return events.splice(0);
    },
    dispose() {
      resident = [];
      renderer.dispose();
    },
  };
}
