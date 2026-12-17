import { layersOf, type TextureKey } from "./texture-page.js";
// Browser adaptation of image.wgsl, textured_surface.wgsl and finalize_color.wgsl.
// Geometry is expanded on the CPU; shading and opacity remain fragment operations.
import { colorTarget, depthState } from "./passes.js";
import type { TextureCommand } from "./texture.js";

const shader = `
struct Frame {
  camera: vec4f, // w: surface rather than image
  light: vec4f,  // w: sample a second image
  shading: vec4f, // w: layer in the light image array
  planes:array<vec4f,4>,
}
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var image_sampler: sampler;
@group(0) @binding(2) var light_image: texture_2d_array<f32>;
@group(0) @binding(3) var dark_image: texture_2d_array<f32>;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) point: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) opacity: f32,
}
@vertex fn vs_main(@location(0) clip: vec4f, @location(1) point_opacity: vec4f,
                   @location(2) normal: vec3f, @location(3) uv: vec2f) -> VertexOutput {
  return VertexOutput(clip, point_opacity.xyz, normal, uv, point_opacity.w);
}

@fragment fn fs_main(v: VertexOutput) -> @location(0) vec4f {
  var color = textureSample(light_image, image_sampler, v.uv, i32(frame.shading.w));
  let pos=vec4f(v.point,1.);
  let cuts=vec4f(dot(frame.planes[0],pos),dot(frame.planes[1],pos),dot(frame.planes[2],pos),dot(frame.planes[3],pos));
  if (frame.camera.w == 0.) {
    if(any(cuts<vec4f(0.))){discard;}
    return vec4f(color.rgb, color.a * v.opacity);
  }

  // Interpolate vertex normals without renormalizing, as at the pin.
  let to_light = normalize(frame.light.xyz - v.point);
  let cosine = dot(to_light, v.normal);
  if (frame.light.w != 0.) {
    let dark = textureSample(dark_image, image_sampler, v.uv, 0);
    color = mix(dark, color, smoothstep(-0.2, 0.2, cosine));
  }
  // Surface alpha is a mask, not an opacity multiplier.
  if (color.a == 0. || any(cuts<vec4f(0.))) { discard; }
  var rgb = color.rgb;
  if (any(frame.shading.xyz != vec3f(0.))) {
    let to_camera = normalize(frame.camera.xyz - v.point);
    let d = 1. - dot(reflect(-to_light, v.normal), to_camera);
    let bright = max(cosine, 0.) * frame.shading.x + frame.shading.y * exp(-3. * d * d);
    rgb = mix(rgb, vec3f(1.), bright) * (1. - max(-cosine, 0.) * frame.shading.z);
  }
  return vec4f(rgb, v.opacity);
}`;

const headerBytes = 112;
const stride = 64;

interface Resource {
  texture: GPUTexture;
  view: GPUTextureView;
  used: boolean;
}

/** Private to one renderer/device. Only immutable image identities are cached. */
export async function textureGPU(device: GPUDevice, samples = 1) {
  const module = device.createShaderModule({
    label: "Image quad and textured surface",
    code: shader,
  });
  const pipeline = (depth: boolean) =>
    device.createRenderPipelineAsync({
      multisample: { count: samples },
      label: depth ? "Textured (less)" : "Textured (always)",
      layout: "auto",
      vertex: {
        module,
        entryPoint: "vs_main",
        buffers: [
          {
            arrayStride: stride,
            attributes: [
              { shaderLocation: 0, offset: 0, format: "float32x4" },
              { shaderLocation: 1, offset: 16, format: "float32x4" },
              { shaderLocation: 2, offset: 32, format: "float32x3" },
              { shaderLocation: 3, offset: 48, format: "float32x2" },
            ],
          },
        ],
      },
      fragment: { module, entryPoint: "fs_main", targets: [colorTarget] },
      depthStencil: depthState(depth),
    });
  const [always, less] = await Promise.all([pipeline(false), pipeline(true)]);
  const samplers = {
    nearest: device.createSampler({
      minFilter: "nearest",
      magFilter: "nearest",
    }),
    linear: device.createSampler({ minFilter: "linear", magFilter: "linear" }),
  };
  const images = new Map<TextureKey, Resource>();
  const buffers: GPUBuffer[] = [];
  let cursor = 0;
  let disposed = false;

  function view(image: TextureKey) {
    const previous = images.get(image);
    if (previous) {
      previous.used = true;
      return previous.view;
    }
    const { width, height } = image;
    if (Math.max(width, height) > device.limits.maxTextureDimension2D)
      throw new RangeError("Texture exceeds WebGPU device dimensions");
    const layers = layersOf(image);
    if (layers.length > device.limits.maxTextureArrayLayers)
      throw new RangeError("WebGPU texture layer limit exceeded");
    const size = { width, height, depthOrArrayLayers: layers.length };
    const texture = device.createTexture({
      label: "Top-first RGBA8",
      size,
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    try {
      // writeTexture accepts tight rows even for widths not divisible by 64.
      for (const [index, layer] of layers.entries()) {
        device.queue.writeTexture(
          { texture, origin: { z: index } },
          layer.pixels(),
          { bytesPerRow: 4 * width },
          { width, height },
        );
      }
      const view = texture.createView({ dimension: "2d-array" });
      images.set(image, { texture, view, used: true });
      return view;
    } catch (error) {
      texture.destroy();
      throw error;
    }
  }
  return {
    begin() {
      if (disposed) throw new Error("WebGPU texture renderer disposed");
      cursor = 0;
      for (const entry of images.values()) entry.used = false;
    },
    draw(pass: GPURenderPassEncoder, cmd: TextureCommand) {
      if (disposed) throw new Error("WebGPU texture renderer disposed");
      const { triangles } = cmd;
      if (!triangles.length) return;
      const bytes = headerBytes + triangles.byteLength;
      if (
        bytes > device.limits.maxBufferSize ||
        triangles.byteLength % (stride * 3) !== 0
      )
        throw new RangeError("Invalid WebGPU textured triangle buffer size");
      // Queue writes precede submission of the entire pass. Reserve a distinct
      // slot per draw, even when several draws share a texture or geometry.
      let buffer = buffers[cursor];
      if (!buffer || buffer.size !== bytes) {
        const replacement = device.createBuffer({
          label: "Texture parameters and vertices",
          size: bytes,
          usage:
            GPUBufferUsage.COPY_DST |
            GPUBufferUsage.VERTEX |
            GPUBufferUsage.UNIFORM,
        });
        buffer?.destroy();
        buffer = buffers[cursor] = replacement;
      }
      cursor++;
      device.queue.writeBuffer(
        buffer,
        0,
        new Float32Array([
          ...cmd.camera,
          Number(cmd.surface),
          ...cmd.light,
          Number(cmd.dark_image !== undefined),
          ...cmd.shading,
          cmd.stack?.layer ?? 0,
          ...(cmd.clipPlanes ?? new Float32Array(16)),
        ]),
      );
      device.queue.writeBuffer(buffer, headerBytes, triangles);
      const current = cmd.depth_test ? less : always;
      const source = cmd.stack?.page ?? cmd.image;
      const group = device.createBindGroup({
        layout: current.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer, size: headerBytes } },
          { binding: 1, resource: samplers[cmd.texture_filter] },
          { binding: 2, resource: view(source) },
          { binding: 3, resource: view(cmd.dark_image ?? source) },
        ],
      });
      pass.setPipeline(current);
      pass.setBindGroup(0, group);
      pass.setVertexBuffer(0, buffer, headerBytes);
      pass.draw(triangles.byteLength / stride);
    },
    end() {
      for (const [image, entry] of images) {
        if (!entry.used) {
          entry.texture.destroy();
          images.delete(image);
        }
      }
      for (const stale of buffers.splice(cursor)) stale.destroy();
    },
    dispose() {
      disposed = true;
      for (const entry of images.values()) entry.texture.destroy();
      images.clear();
      for (const buffer of buffers) buffer.destroy();
      buffers.length = 0;
    },
  };
}
