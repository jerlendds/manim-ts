// Browser counterpart of manimlib/window.py. The host owns the canvas and GPU.
import { read_shader_file } from "./renderer/shader-source.js";
import type { Scene } from "./scene/scene.js";
import type { SnapshotRenderer, Frame } from "./camera/camera.js";
import type { Vec3 } from "./utils/math.js";
import { to_key, to_mods } from "./event-keys.js";
export function pixel_coords_to_space_coords(
  scene: Scene,
  width: number,
  height: number,
  px: number,
  py: number,
  relative = false,
): Vec3 {
  if (!(width > 0 && height > 0))
    throw new RangeError("Preview requires a nonempty viewport");
  const origin = relative ? 0 : 0.5;
  return scene.frame.from_fixed_frame_point(
    [
      (px / width - origin) * scene.frame.reference_shape[0],
      (py / height - origin) * scene.frame.reference_shape[1],
      0,
    ],
    relative,
  );
}

type Position = { x: number; y: number };
type Modifiers = number | readonly string[];
type Key = { key: string; modifiers: Modifiers };
type Button = Position & { button: number; modifiers: Modifiers };
function mask(modifiers: Modifiers) {
  return typeof modifiers === "number" ? modifiers : to_mods(modifiers);
}
type Monitor = {
  availWidth: number;
  availHeight: number;
  availLeft?: number;
  availTop?: number;
};
export class Window {
  private pressed_keys = new Set<number>();
  private undrawn_event = true;
  private closing = false;
  private pointer_position: readonly [number, number] = [0, 0];
  constructor(
    readonly canvas: HTMLCanvasElement,
    readonly renderer: SnapshotRenderer,
    private scene: Scene,
    private readonly disconnect?: () => void,
  ) {}
  init_for_scene(scene: Scene) {
    if (this.closed) throw new Error("Window is closed");
    this.release_keys();
    this.scene = scene;
    this.pointer_position = [0, 0];
    this.note_event();
  }
  get_size() {
    return [this.canvas.width, this.canvas.height] as const;
  }
  private surface?: {
    device: GPUDevice;
    context: GPUCanvasContext;
    pipeline: GPURenderPipeline;
    sampler: GPUSampler;
  };
  /** For externally rendered texture views. Normal frame sinks already own
   * their context and must not be reconfigured. */
  configure(
    device: GPUDevice,
    format: GPUTextureFormat = navigator.gpu.getPreferredCanvasFormat(),
  ) {
    if (this.closed) throw new Error("Window is closed");
    const context = this.canvas.getContext("webgpu");
    if (!context) throw new Error("Canvas has no WebGPU context");
    const plain = format.replace(/-srgb$/, "") as GPUTextureFormat;
    const resources = this.init_present_resources(device, plain);
    context.configure({ device, format: plain });
    this.surface = { device, context, ...resources };
  }
  init_present_resources(device: GPUDevice, format: GPUTextureFormat) {
    const code = read_shader_file("present.wgsl");
    if (!code) throw new Error("Missing presentation shader");
    const module = device.createShaderModule({ code });
    const pipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "vs_main" },
      fragment: { module, entryPoint: "fs_main", targets: [{ format }] },
    });
    return {
      pipeline,
      sampler: device.createSampler({
        minFilter: "linear",
        magFilter: "linear",
      }),
    };
  }
  /** Yield to the browser's event loop instead of invoking a GLFW pump. */
  async poll_events() {
    if (this.closed) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  draw_scene() {
    if (this.closed) throw new Error("Window is closed");
    if (!this.renderer.render_scene)
      throw new Error("Native drawing requires a WebGPU renderer");
    this.renderer.render_scene(this.scene.camera, ...this.scene.mobjects);
    this.undrawn_event = false;
  }
  show(frame: Frame | GPUTextureView) {
    this.draw(frame);
  }
  draw(frame: Frame | GPUTextureView = this.scene.preview_frame(0)) {
    if (this.closed) throw new Error("Window is closed");
    if ("dots" in frame) this.renderer.render(frame);
    else {
      if (!this.surface)
        throw new Error(
          "Call configure(device) before presenting texture views",
        );
      const { device, context, pipeline, sampler } = this.surface;
      const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: frame },
          { binding: 1, resource: sampler },
        ],
      });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: context.getCurrentTexture().createView(),
            loadOp: "clear",
            clearValue: [0, 0, 0, 1],
            storeOp: "store",
          },
        ],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(3);
      pass.end();
      device.queue.submit([encoder.finish()]);
    }
    this.undrawn_event = false;
  }
  async present(frame?: Frame | GPUTextureView) {
    if (frame) this.show(frame);
  }
  get is_closing() {
    return this.closing;
  }
  get closed() {
    return this.closing;
  }
  has_undrawn_event() {
    return this.undrawn_event;
  }
  is_key_pressed(key: number) {
    return this.pressed_keys.has(key);
  }
  focus() {
    this.canvas.focus();
  }
  destroy() {
    this.on_close();
  }
  get_monitor(
    index = 0,
    monitors: readonly Monitor[] = [
      this.canvas.ownerDocument.defaultView!.screen,
    ],
  ) {
    return monitors[Math.min(index, monitors.length - 1)];
  }
  get_monitor_area(monitor?: Monitor) {
    return monitor
      ? ([
          monitor.availLeft ?? 0,
          monitor.availTop ?? 0,
          monitor.availWidth,
          monitor.availHeight,
        ] as const)
      : ([0, 0, 1920, 1080] as const);
  }
  get_default_size(monitor: Monitor | undefined, full_screen = false) {
    const width = Math.floor(
      this.get_monitor_area(monitor)[2] / (full_screen ? 1 : 2),
    );
    const [w, h] = this.scene.frame.reference_shape;
    return [width, Math.trunc((width * h) / w)] as const;
  }
  get_position(monitor: Monitor | undefined, position: string) {
    if (!/^[UOD][LOR]$/.test(position))
      throw new RangeError("Invalid window position");
    const [left, top, width, height] = this.get_monitor_area(monitor);
    const rect = this.canvas.getBoundingClientRect();
    return [
      Math.trunc(
        left + ("LOR".indexOf(position[1]!) * (width - rect.width)) / 2,
      ),
      Math.trunc(
        top + ("UOD".indexOf(position[0]!) * (height - rect.height)) / 2,
      ),
    ] as const;
  }
  note_event() {
    this.undrawn_event = true;
  }
  pixel_coords_to_space_coords(x: number, y: number, relative = false) {
    const { width, height } = this.canvas.getBoundingClientRect();
    return pixel_coords_to_space_coords(
      this.scene,
      width,
      height,
      x,
      y,
      relative,
    );
  }
  event_position(e: Position) {
    return [e.x, this.canvas.getBoundingClientRect().height - e.y] as const;
  }
  event_point(e: Position) {
    return this.pixel_coords_to_space_coords(...this.event_position(e));
  }
  on_pointer_move(e: Position & { buttons: number; modifiers: Modifiers }) {
    this.note_event();
    const [x, y] = this.event_position(e);
    const [px, py] = this.pointer_position;
    this.pointer_position = [x, y];
    const p = this.pixel_coords_to_space_coords(x, y),
      d = this.pixel_coords_to_space_coords(x - px, y - py, true);
    if (e.buttons) this.scene.on_mouse_drag(p, d, e.buttons, mask(e.modifiers));
    else this.scene.on_mouse_motion(p, d);
  }
  on_pointer_down(e: Button) {
    this.note_event();
    this.pointer_position = this.event_position(e);
    this.scene.on_mouse_press(this.event_point(e), e.button, mask(e.modifiers));
  }
  on_pointer_up(e: Button) {
    this.note_event();
    this.scene.on_mouse_release(
      this.event_point(e),
      e.button,
      mask(e.modifiers),
    );
  }
  on_wheel(e: Position & { dx: number; dy: number }) {
    this.note_event();
    const x = e.dx / 100,
      y = e.dy / 100;
    this.scene.on_mouse_scroll(
      this.event_point(e),
      this.pixel_coords_to_space_coords(x, y, true),
      x,
      y,
    );
  }
  on_key_down(e: Key) {
    this.note_event();
    const key = to_key(e.key);
    if (key === undefined) return;
    this.pressed_keys.add(key);
    this.scene.on_key_press(key, mask(e.modifiers));
  }
  on_key_up(e: Key) {
    this.note_event();
    const key = to_key(e.key);
    if (key === undefined) return;
    this.pressed_keys.delete(key);
    this.scene.on_key_release(key, mask(e.modifiers));
  }
  release_keys() {
    for (const key of this.pressed_keys) this.scene.on_key_release(key, 0);
    this.pressed_keys.clear();
  }
  on_resize(e: { width: number; height: number }) {
    this.note_event();
    this.scene.on_resize?.(e.width, e.height);
  }
  on_close() {
    if (this.closing) return;
    this.closing = true;
    this.note_event();
    this.release_keys();
    this.surface?.context.unconfigure();
    this.surface = undefined;
    this.disconnect?.();
    this.scene.on_close?.();
  }
}
