// Browser counterpart of the input and presentation loop in manimlib/window.py.
// The caller owns the canvas, renderer and scene. This adapter owns only DOM
// bindings, pointer capture, and the animation-frame request.
import {
  EndScene,
  type PresentationOptions,
  type Presentation,
  type Scene,
} from "./scene/scene.js";
import { type Renderer } from "./renderer/renderer.js";

import { to_key, Mods, Keys } from "./event-keys.js";

import { Window } from "./window.js";
export { Window, pixel_coords_to_space_coords } from "./window.js";
function mods(e: MouseEvent | KeyboardEvent) {
  return (
    (e.shiftKey ? Mods.SHIFT : 0) |
    (e.ctrlKey ? Mods.CTRL : 0) |
    (e.altKey ? Mods.ALT : 0) |
    (e.metaKey ? Mods.CMD : 0)
  );
}
export function attachPreview(
  canvas: HTMLCanvasElement,
  scene: Scene,
  renderer: Renderer,
  { native = false }: { native?: boolean } = {},
) {
  if (native && !renderer.render_scene)
    throw new Error("Native drawing requires a WebGPU renderer");
  const controller = new AbortController(),
    signal = controller.signal;
  const previousTabIndex = canvas.getAttribute("tabindex"),
    touch = canvas.style.touchAction;
  if (canvas.tabIndex < 0) canvas.tabIndex = 0;
  canvas.style.touchAction = "none";
  const viewport = new Window(canvas, renderer, scene, dispose);
  let active: number | undefined;
  function pointer(e: MouseEvent) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      button: e.button + 1,
      buttons: e.buttons,
      modifiers: mods(e),
    };
  }
  canvas.addEventListener(
    "pointermove",
    (e) => {
      if (e.isPrimary) viewport.on_pointer_move(pointer(e));
    },
    { signal },
  );
  canvas.addEventListener(
    "pointerdown",
    (e) => {
      if (!e.isPrimary) return;
      canvas.focus({ preventScroll: true });
      const event = pointer(e);
      canvas.setPointerCapture(e.pointerId);
      active = e.pointerId;
      if (e.pointerType === "touch")
        scene.on_mouse_motion(viewport.event_point(event), [0, 0, 0]);
      viewport.on_pointer_down(event);
    },
    { signal },
  );
  function release(e: PointerEvent) {
    if (active !== e.pointerId) return;
    active = undefined;
    viewport.on_pointer_up(pointer(e));
  }
  canvas.addEventListener("pointerup", release, { signal });
  canvas.addEventListener("pointercancel", release, { signal });
  canvas.addEventListener("lostpointercapture", release, { signal });
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();

      const unit =
        e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? canvas.clientHeight : 1;
      viewport.on_wheel({
        ...pointer(e),
        dx: e.deltaX * unit,
        dy: e.deltaY * unit,
      });
    },
    { signal, passive: false },
  );
  canvas.addEventListener(
    "keydown",
    (e) => {
      const key = to_key(e.key);
      if (key === undefined) return;
      if (
        key === Keys.SPACE ||
        key === Keys.RIGHT ||
        key === Keys.LEFT ||
        key === Keys.UP ||
        key === Keys.DOWN
      )
        e.preventDefault();
      viewport.on_key_down({ key: e.key, modifiers: mods(e) });
    },
    { signal },
  );
  canvas.addEventListener(
    "keyup",
    (e) => {
      viewport.on_key_up({ key: e.key, modifiers: mods(e) });
    },
    { signal },
  );
  const blur = () => viewport.release_keys();
  canvas.addEventListener("blur", blur, { signal });
  const sizes =
    typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver((entries) => {
          for (const { contentRect } of entries)
            if (!signal.aborted) viewport.on_resize(contentRect);
        });
  sizes?.observe(canvas);
  canvas.ownerDocument.addEventListener(
    "visibilitychange",
    () => {
      if (canvas.ownerDocument.hidden) scene.on_hide?.();
      else scene.on_show?.();
    },
    { signal },
  );
  let playing = false;
  let pending: ((error: Error) => void) | undefined;
  let request = 0,
    last: number | undefined;
  function dispose() {
    if (signal.aborted) return;
    controller.abort();
    sizes?.disconnect();
    pending?.(new EndScene());
    cancelAnimationFrame(request);
    if (previousTabIndex === null) canvas.removeAttribute("tabindex");
    else canvas.setAttribute("tabindex", previousTabIndex);
    canvas.style.touchAction = touch;
    if (active !== undefined) {
      if (canvas.hasPointerCapture(active))
        canvas.releasePointerCapture(active);
      active = undefined;
      scene.on_mouse_release(scene.mouse_drag_point.get_location(), 0, 0);
    }
    viewport.destroy();
  }
  function present(now: number) {
    if (playing || signal.aborted) return;
    if (scene.quit_interaction || viewport.closed) {
      dispose();
      return;
    }
    const dt = last === undefined ? 0 : (now - last) / 1000;
    last = now;
    try {
      if (native) {
        scene.advance_preview(dt);
        viewport.draw_scene();
      } else viewport.show(scene.preview_frame(dt));
    } catch (error) {
      dispose();
      throw error;
    }
    if (!signal.aborted && !playing) request = requestAnimationFrame(present);
  }
  request = requestAnimationFrame(present);
  // Transfer the single animation-frame clock to the scene for authored
  // playback. Deadlines use simulation time, not frame-callback counts.
  async function run({
    onNote,
    ...options
  }: PresentationOptions & { onNote?: (message: string) => void } = {}) {
    if (signal.aborted) throw new Error("Preview disposed");
    if (playing) throw new Error("Preview already running");
    playing = true;
    cancelAnimationFrame(request);
    let epoch = performance.now() - scene.time * 1000;
    const host: Presentation = {
      renderer,
      focus() {
        canvas.focus();
      },
      get closed() {
        return signal.aborted || viewport.closed;
      },
      note(message) {
        onNote?.(message);
      },
      present_scene: native
        ? async (_scene, time) => {
            await host.present(undefined, time);
            viewport.draw_scene();
          }
        : undefined,
      async present(frame, time) {
        if (signal.aborted) throw new EndScene();
        if (pending) throw new Error("Concurrent presentation");
        const now = performance.now();
        // Rebase after a seek, a skipped segment or a throttled background tab.
        const delta = epoch + time * 1000 - now;
        if (delta > 1000 / scene.fps + 2 || delta < -250)
          epoch = now - time * 1000;
        const due = epoch + time * 1000;
        await new Promise<void>((resolve, reject) => {
          pending = (error) => {
            pending = undefined;
            reject(error);
          };
          const tick = (stamp: number) => {
            if (scene.quit_interaction || viewport.closed || signal.aborted) {
              pending?.(new EndScene());
              return;
            }
            if (stamp + 0.1 < due) {
              request = requestAnimationFrame(tick);
              return;
            }
            pending = undefined;
            resolve();
          };
          request = requestAnimationFrame(tick);
        });
        if (signal.aborted) throw new EndScene();
        if (frame) viewport.show(frame);
      },
    };
    try {
      await scene.run_presented(host, options);
    } finally {
      playing = false;
      last = undefined;
      if (scene.quit_interaction) dispose();
      else if (!signal.aborted) request = requestAnimationFrame(present);
    }
  }
  return { dispose, run, window: viewport };
}
