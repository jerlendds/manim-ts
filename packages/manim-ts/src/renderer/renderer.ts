import { NativeRenderer } from "./native-renderer.js";
import { Gpu } from "./gpu.js";
import type { Mobject } from "../mobject/mobject.js";
import { Bundling } from "./gpu-state.js";
export { Bundling } from "./gpu-state.js";
import { fractalGL, fractalGPU } from "./fractal-pass.js";
import { link, textureGL } from "./texture-gl.js";
import { textureGPU } from "./texture-wgpu.js";
import {
  plan,
  vectorVertex,
  vectorFragment,
  glPass,
  vectorPipelines,
  vertexBytes,
  depthState,
  colorTarget,
} from "./passes.js";
import { Camera, type Frame } from "../camera/camera.js";

type Draws = ReturnType<typeof plan>["draws"];
function sameDraws(previous: Draws, next: Draws) {
  return (
    previous.length === next.length &&
    next.every((draw, i) => {
      const prior = previous[i];
      return (
        prior &&
        prior.kind !== "texture" &&
        prior.kind !== "fractal" &&
        draw.kind === prior.kind &&
        draw.depth_test === prior.depth_test &&
        draw.first === prior.first &&
        draw.count === prior.count
      );
    })
  );
}

export interface Renderer {
  render_scene?(camera: Camera, ...roots: Mobject[]): void;
  render(frame: Frame): void;
  /** Top scanline first; RGBA8 independent of subsequent renders. */
  read(): Promise<Uint8Array>;
  dispose(): void;
}

// true_dot.wgsl: keep the public 64-byte instance, pack five additional
// vec4 attributes on upload. Zero material coefficients select the unlit path.
const stride = 144;
function packDots({ dots, dotLighting, dotClip }: Frame, maxBytes: number) {
  const count = dots.length / 16;
  if (count * stride > maxBytes) throw new RangeError("Too many dots");
  if (
    dotLighting &&
    (dotLighting.length !== count * 8 || !dotLighting.every(Number.isFinite))
  )
    throw new RangeError("Malformed dot lighting");
  if (
    dotClip &&
    (dotClip.length !== count * 12 || !dotClip.every(Number.isFinite))
  )
    throw new RangeError("Malformed dot clipping");
  const packed = new Float32Array(count * 36);
  for (let i = 0; i < count; i++) {
    packed.set(dots.subarray(i * 16, i * 16 + 16), i * 36);
    if (dotClip) packed.set(dotClip.subarray(i * 12, i * 12 + 12), i * 36 + 24);
    if (dotLighting)
      packed.set(dotLighting.subarray(i * 8, i * 8 + 8), i * 36 + 16);
  }
  return packed;
}
function validate({ width, height, dots, background }: Frame, limit: number) {
  if (
    background &&
    (background.length !== 4 || !background.every((v) => v >= 0 && v <= 1))
  )
    throw new RangeError("Invalid background");
  for (const size of [width, height]) {
    if (!Number.isInteger(size) || size <= 0 || size > limit)
      throw new RangeError("Invalid render target dimension");
  }
  if (dots.byteLength % 64 || !dots.every(Number.isFinite))
    throw new RangeError("Malformed dot records");
  for (let i = 0; i < dots.length; i += 16) {
    if (Number(dots[i + 3]) < 0 || Number(dots[i + 8]) < 0)
      throw new RangeError("Negative radius or AA width");
  }
}

const vertex = `#version 300 es
layout(location=0) in vec4 point;
layout(location=1) in vec4 rgba;
layout(location=2) in vec2 style;
layout(location=3) in vec3 rightAxis;
layout(location=4) in vec3 upAxis;
layout(location=5) in vec4 localLight;
layout(location=6) in vec4 material;
layout(location=7) in vec4 centerCut;
layout(location=8) in vec4 rightCut;
layout(location=9) in vec4 upCut;
out vec4 cuts;
flat out vec4 light;
flat out vec3 shading;
uniform vec2 size;
flat out vec3 center, axisX, axisY;
out vec4 color;
out vec2 params;
void main() {
  const vec2 corners[6] = vec2[6](vec2(-1,-1), vec2(-1,1), vec2(1,-1),
    vec2(1,-1), vec2(-1,1), vec2(1,1));
  light=localLight; shading=material.xyz;
  center=point.xyz; axisX=rightAxis; axisY=upAxis;
  vec2 uv = corners[gl_VertexID];
  cuts=centerCut+uv.x*rightCut+uv.y*upCut;
  vec3 v=point.xyz+uv.x*rightAxis+uv.y*upAxis;
  gl_Position = vec4(v.xy*2./size,-0.1*v.z,1.-v.z);
  color = rgba;
  params = vec2(point.w>0.?style.x/point.w:0.,style.y);
}`;
const fragment = `#version 300 es
precision highp float;
uniform vec2 size;
flat in vec3 center, axisX, axisY;
flat in vec4 light;
flat in vec3 shading;
in vec4 color;
in vec4 cuts;
in vec2 params;
out vec4 result;
void main() {
  if(any(lessThan(cuts,vec4(0.))))discard;
  // Solve the projected billboard at the pixel center, independent of
  // subpixel rasterizer rounding of the triangle corners.
  vec2 p=gl_FragCoord.xy-0.5*size;
  vec2 d=p*(1.-center.z)-center.xy;
  vec2 a=axisX.xy+p*axisX.z, b=axisY.xy+p*axisY.z;
  float det=a.x*b.y-a.y*b.x;
  if(det==0.) discard;
  vec2 uv=vec2(d.x*b.y-d.y*b.x,a.x*d.y-a.y*d.x)/det;
  float r=length(uv);
  if (r>1.) discard;
  float alpha = color.a;
  if (params.y>0.) alpha *= pow(1.-r,params.y);
  if (1.-params.x<1.) alpha *= 1.-smoothstep(1.-params.x,1.,r);
  vec3 rgb=color.rgb;
  if(any(notEqual(shading,vec3(0.)))){
    vec3 n=vec3(uv,sqrt(max(0.,1.-r*r)));
    vec3 l=normalize(light.xyz-n),view=normalize(vec3(0.,0.,light.w)-n);
    float c=dot(l,n),d=1.-dot(reflect(-l,n),view);
    float k=max(c,0.)*shading.x+shading.y*exp(-3.*d*d);
    rgb=mix(rgb,vec3(1.),k)*(1.-max(-c,0.)*shading.z);
  }
  result = vec4(rgb,alpha);
}`;

function createMultisampleTarget(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
) {
  const framebuffer = gl.createFramebuffer(),
    color = gl.createRenderbuffer(),
    depth = gl.createRenderbuffer();
  const dispose = () => {
    gl.deleteFramebuffer(framebuffer);
    gl.deleteRenderbuffer(color);
    gl.deleteRenderbuffer(depth);
  };
  try {
    if (!framebuffer || !color || !depth)
      throw new Error("MSAA attachment allocation failed");
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    for (const [buffer, format, slot] of [
      [color, gl.RGBA8, gl.COLOR_ATTACHMENT0],
      [depth, gl.DEPTH24_STENCIL8, gl.DEPTH_STENCIL_ATTACHMENT],
    ] as const) {
      gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
      gl.renderbufferStorageMultisample(
        gl.RENDERBUFFER,
        4,
        format,
        width,
        height,
      );
      if (
        gl.getRenderbufferParameter(
          gl.RENDERBUFFER,
          gl.RENDERBUFFER_SAMPLES,
        ) !== 4
      )
        throw new Error("Four-sample renderbuffer unavailable");
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, slot, gl.RENDERBUFFER, buffer);
    }
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw new Error("Incomplete MSAA framebuffer");
    return { width, height, framebuffer, dispose };
  } catch (error) {
    dispose();
    throw error;
  } finally {
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
}

function webgl(canvas: HTMLCanvasElement, defaultSamples: number): Renderer {
  const gl = canvas.getContext("webgl2", {
    antialias: false,
    depth: true,
    stencil: true,
    preserveDrawingBuffer: true,
  });
  if (!gl) throw Error("WebGL2 unavailable");
  const program = gl.createProgram();
  if (!program) throw Error("Program allocation failed");
  const buffer = gl.createBuffer();
  const vectorBuffer = gl.createBuffer(),
    vectorProgram = gl.createProgram();
  const dotArray = gl.createVertexArray(),
    vectorArray = gl.createVertexArray();
  let fractal: ReturnType<typeof fractalGL> | undefined;
  let textures: ReturnType<typeof textureGL> | undefined;
  let valid = false,
    disposed = false;
  let multisampled: ReturnType<typeof createMultisampleTarget> | undefined;
  const lost = () => dispose();
  function dispose() {
    if (disposed || !gl) return;
    disposed = true;
    canvas.removeEventListener("webglcontextlost", lost);
    multisampled?.dispose();
    gl.useProgram(null);
    fractal?.dispose();
    textures?.dispose();
    gl.deleteProgram(program);
    gl.bindVertexArray(null);
    gl.deleteVertexArray(vectorArray);
    gl.deleteVertexArray(dotArray);
    gl.deleteProgram(vectorProgram);
    gl.deleteBuffer(vectorBuffer);
    gl.deleteBuffer(buffer);
  }
  const check = () => {
    if (disposed || gl.isContextLost())
      throw Error("WebGL2 renderer lost/disposed");
    const error = gl.getError();
    if (error !== gl.NO_ERROR) throw Error("WebGL2 error: " + error);
  };
  try {
    if (!buffer) throw Error("Vertex allocation failed");
    if (!vectorBuffer || !vectorProgram || !vectorArray || !dotArray)
      throw Error("WebGL resource allocation failed");
    if (Number(gl.getParameter(gl.DEPTH_BITS)) < 16)
      throw Error("WebGL2 requires depth attachment");
    if (Number(gl.getParameter(gl.STENCIL_BITS)) < 8)
      throw Error("WebGL2 requires eight stencil bits");
    link(gl, vectorProgram, vectorVertex, vectorFragment, "vector");
    gl.bindVertexArray(vectorArray);
    gl.bindBuffer(gl.ARRAY_BUFFER, vectorBuffer);
    for (let i = 0; i < 4; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, vertexBytes, 16 * i);
    }
    link(gl, program, vertex, fragment, "true_dot");
    gl.bindVertexArray(dotArray);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enable(gl.DEPTH_TEST);
    gl.clearDepth(1);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(
      gl.SRC_ALPHA,
      gl.ONE_MINUS_SRC_ALPHA,
      gl.ONE,
      gl.ONE_MINUS_SRC_ALPHA,
    );
    gl.clearColor(0, 0, 0, 1);
    const size = gl.getUniformLocation(program, "size");
    const vectorSize = gl.getUniformLocation(vectorProgram, "size");
    if (!vectorSize) throw Error("Missing vector viewport");
    const limit = Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
    const imageLimit = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
    const fractalPass = fractalGL(gl);
    fractal = fractalPass;
    const texturePass = textureGL(gl);
    textures = texturePass;
    check();
    canvas.addEventListener("webglcontextlost", lost);
    return {
      dispose,
      render(frame) {
        check();
        validate(frame, limit);
        const { draws, uploads, bytes } = plan(frame, 0x7fffffff, imageLimit);
        valid = false;
        const { width, height } = frame;
        const dots = packDots(frame, 0x7fffffff);
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        if (
          gl.drawingBufferWidth !== width ||
          gl.drawingBufferHeight !== height
        )
          throw Error("WebGL2 target truncated");
        const samples = frame.samples ?? defaultSamples;
        if (![0, 1, 4].includes(samples))
          throw new RangeError("Invalid sample count");
        if (
          multisampled &&
          (samples !== 4 ||
            multisampled.width !== width ||
            multisampled.height !== height)
        ) {
          multisampled.dispose();
          multisampled = undefined;
        }
        if (samples === 4)
          multisampled ??= createMultisampleTarget(gl, width, height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, multisampled?.framebuffer ?? null);
        gl.viewport(0, 0, width, height);
        gl.clearColor(...(frame.background ?? [0, 0, 0, 1]));
        gl.colorMask(true, true, true, true);
        gl.disable(gl.STENCIL_TEST);
        gl.depthMask(true);
        gl.clear(
          gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT | gl.DEPTH_BUFFER_BIT,
        );
        if (dots.length) {
          gl.useProgram(program);
          gl.uniform2f(size, width, height);
          gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
          gl.bufferData(gl.ARRAY_BUFFER, dots, gl.DYNAMIC_DRAW);
        }
        if (bytes) {
          gl.useProgram(vectorProgram);
          gl.uniform2f(vectorSize, width, height);
          gl.bindBuffer(gl.ARRAY_BUFFER, vectorBuffer);
          gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.DYNAMIC_DRAW);
          let offset = 0;
          for (const data of uploads) {
            gl.bufferSubData(gl.ARRAY_BUFFER, offset, data);
            offset += data.byteLength;
          }
        }
        texturePass.begin();
        try {
          for (const draw of draws) {
            if (draw.kind === "texture" || draw.kind === "fractal") {
              gl.disable(gl.STENCIL_TEST);
              gl.depthMask(true);
              gl.depthFunc(draw.depth_test ? gl.LESS : gl.ALWAYS);
              if (draw.kind === "fractal") fractalPass.draw(draw);
              else texturePass.draw(draw);
              continue;
            }
            const { kind, first, count, depth_test } = draw;
            // Disabling DEPTH_TEST would suppress writes, unlike compare-always.
            gl.depthMask(kind !== "count");
            gl.depthFunc(depth_test ? gl.LESS : gl.ALWAYS);
            if (kind === "dots") {
              gl.disable(gl.STENCIL_TEST);
              gl.useProgram(program);
              gl.bindVertexArray(dotArray);
              gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
              // WebGL 2 has no base-instance parameter. Rebase instance attributes.
              for (let i = 0; i < 10; i++) {
                gl.enableVertexAttribArray(i);
                gl.vertexAttribPointer(
                  i,
                  i < 2 || i >= 5 ? 4 : i === 2 ? 2 : 3,
                  gl.FLOAT,
                  false,
                  stride,
                  first * stride +
                    (i >= 5
                      ? 64 + (i - 5) * 16
                      : i < 3
                        ? 16 * i
                        : 40 + 12 * (i - 3)),
                );
                gl.vertexAttribDivisor(i, 1);
              }
              gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);
            } else {
              gl.useProgram(vectorProgram);
              gl.bindVertexArray(vectorArray);
              glPass(gl, kind);
              gl.drawArrays(gl.TRIANGLES, first, count);
            }
          }
        } finally {
          texturePass.end();
        }
        check();
        if (multisampled) {
          gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
          gl.blitFramebuffer(
            0,
            0,
            width,
            height,
            0,
            0,
            width,
            height,
            gl.COLOR_BUFFER_BIT,
            gl.NEAREST,
          );
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
          check();
        }
        valid = true;
      },
      async read() {
        check();
        if (!valid) throw Error("No rendered frame");
        const { width, height } = canvas;
        const pixels = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        check();
        const rows = new Uint8Array(pixels.length);
        for (let i = 0; i < height; i++)
          rows.set(
            pixels.subarray(i * width * 4, (i + 1) * width * 4),
            (height - i - 1) * width * 4,
          );
        return rows;
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

const code = `
@group(0) @binding(0) var<uniform> size: vec2f;
struct V {
 @builtin(position) pos: vec4f,
 @location(0) @interpolate(flat) center:vec3f,
 @location(3) @interpolate(flat) axisX:vec3f,
 @location(4) @interpolate(flat) axisY:vec3f,
 @location(1) color: vec4f,
 @location(2) params: vec2f,
 @location(5) @interpolate(flat) light:vec4f,
 @location(6) @interpolate(flat) shading:vec3f,
 @location(7) cuts:vec4f,
}
@vertex fn vs(@builtin(vertex_index) i:u32, @location(0) p:vec4f, @location(1) color:vec4f, @location(2) style:vec2f,@location(3) rightAxis:vec3f,@location(4) upAxis:vec3f,@location(5) light:vec4f,@location(6) material:vec4f,@location(7) centerCut:vec4f,@location(8) rightCut:vec4f,@location(9) upCut:vec4f)->V {
 let corners=array<vec2f,6>(vec2f(-1,-1),vec2f(-1,1),vec2f(1,-1),vec2f(1,-1),vec2f(-1,1),vec2f(1,1));
 let uv=corners[i];
 var aa=0.;
 if(p.w>0.){aa=style.x/p.w;}
 let v=p.xyz+uv.x*rightAxis+uv.y*upAxis;
 return V(vec4f(v.xy*2./size,0.5*(1.-1.1*v.z),1.-v.z),p.xyz,rightAxis,upAxis,color,vec2f(aa,style.y),light,material.xyz,centerCut+uv.x*rightCut+uv.y*upCut);
}
@fragment fn fs(v:V)->@location(0) vec4f {
 if(any(v.cuts<vec4f(0.))){discard;}
 let p=(v.pos.xy-0.5*size)*vec2f(1.,-1.);
 let d=p*(1.-v.center.z)-v.center.xy;
 let a=v.axisX.xy+p*v.axisX.z;
 let b=v.axisY.xy+p*v.axisY.z;
 let det=a.x*b.y-a.y*b.x;
 if(det==0.){discard;}
 let uv=vec2f(d.x*b.y-d.y*b.x,a.x*d.y-a.y*d.x)/det;
 let r=length(uv);
 if(r>1.){discard;}
 var alpha=v.color.a;
 if(v.params.y>0.){alpha*=pow(1.-r,v.params.y);}
 if(1.-v.params.x<1.){alpha*=1.-smoothstep(1.-v.params.x,1.,r);}
 var rgb=v.color.rgb;
 if(any(v.shading!=vec3f(0.))){
    let n=vec3f(uv,sqrt(max(0.,1.-r*r)));
    let l=normalize(v.light.xyz-n);
    let eye=normalize(vec3f(0.,0.,v.light.w)-n);
    let c=dot(l,n);
    let d=1.-dot(reflect(-l,n),eye);
    let k=max(c,0.)*v.shading.x+v.shading.y*exp(-3.*d*d);
    rgb=mix(rgb,vec3f(1.),k)*(1.-max(-c,0.)*v.shading.z);
 }
 return vec4f(rgb,alpha);
}`;

export interface WebGPURenderer extends Renderer {
  render_scene(camera: Camera, ...roots: Mobject[]): void;
}
async function webgpu(
  canvas: HTMLCanvasElement,
  samples: number,
): Promise<WebGPURenderer> {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw Error("WebGPU adapter unavailable");
  const context = canvas.getContext("webgpu");
  if (!context) throw Error("WebGPU context unavailable");
  const device = await adapter.requestDevice();
  let fault: string | undefined;
  let fractal: Awaited<ReturnType<typeof fractalGPU>> | undefined;
  let textures: Awaited<ReturnType<typeof textureGPU>> | undefined;
  let native: NativeRenderer | undefined;
  let msaa: GPUTexture | undefined;
  let target: GPUTexture | undefined, buffer: GPUBuffer | undefined;
  let stencil: GPUTexture | undefined, vectors: GPUBuffer | undefined;
  const dispose = () => {
    if (fault) return;
    fault = "WebGPU renderer disposed";
    native?.dispose();
    native?.gpu.dispose();
    fractal?.dispose();
    textures?.dispose();
    context.unconfigure();
    device.destroy();
  };
  device.lost.then((info) => {
    if (!fault) {
      dispose();
      fault = "WebGPU lost: " + info.message;
    }
  });
  device.onuncapturederror = (e) => {
    dispose();
    fault = e.error.message;
  };
  const check = () => {
    if (fault) throw Error(fault);
  };
  try {
    const format = "rgba8unorm";
    const bundling = new Bundling();
    let previous: Draws = [];
    context.configure({
      device,
      format,
      usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const module = device.createShaderModule({ code, label: "true_dot" });
    const dotLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: "uniform", minBindingSize: 8 },
        },
      ],
    });
    const layout = device.createPipelineLayout({
      bindGroupLayouts: [dotLayout],
    });
    const dotPipeline = (test: boolean) =>
      device.createRenderPipelineAsync({
        multisample: { count: samples },
        layout,
        vertex: {
          module,
          entryPoint: "vs",
          buffers: [
            {
              arrayStride: stride,
              stepMode: "instance",
              attributes: [
                { shaderLocation: 0, offset: 0, format: "float32x4" },
                { shaderLocation: 1, offset: 16, format: "float32x4" },
                { shaderLocation: 2, offset: 32, format: "float32x2" },
                { shaderLocation: 3, offset: 40, format: "float32x3" },
                { shaderLocation: 4, offset: 52, format: "float32x3" },
                { shaderLocation: 5, offset: 64, format: "float32x4" },
                { shaderLocation: 6, offset: 80, format: "float32x4" },
                { shaderLocation: 7, offset: 96, format: "float32x4" },
                { shaderLocation: 8, offset: 112, format: "float32x4" },
                { shaderLocation: 9, offset: 128, format: "float32x4" },
              ],
            },
          ],
        },
        fragment: {
          module,
          entryPoint: "fs",
          targets: [colorTarget],
        },
        depthStencil: depthState(test),
      });
    const [always, less, pipelines, texturePass, fractalPass] =
      await Promise.all([
        dotPipeline(false),
        dotPipeline(true),
        vectorPipelines(device, layout, samples),
        textureGPU(device, samples),
        fractalGPU(device, samples),
      ]);
    fractal = fractalPass;
    textures = texturePass;
    const size = device.createBuffer({
      size: 8,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const group = device.createBindGroup({
      layout: dotLayout,
      entries: [{ binding: 0, resource: { buffer: size } }],
    });
    function prepareTarget(width: number, height: number) {
      if (
        !target ||
        !stencil ||
        target.width !== width ||
        target.height !== height
      ) {
        canvas.width = width;
        canvas.height = height;
        target?.destroy();
        stencil?.destroy();
        msaa?.destroy();
        msaa =
          samples > 1
            ? device.createTexture({
                format,
                size: [width, height],
                sampleCount: samples,
                usage: GPUTextureUsage.RENDER_ATTACHMENT,
              })
            : undefined;
        stencil = device.createTexture({
          sampleCount: samples,
          format: depthState(false).format,
          size: [width, height],
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
        target = device.createTexture({
          format,
          size: [width, height],
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
        });
      }
      return { target, stencil };
    }
    check();
    return {
      dispose,
      render_scene(camera, ...roots) {
        check();
        camera.resize_target();
        const { width, height } = camera;
        if ((camera.samples || 1) !== samples)
          throw new RangeError("Camera and pipeline sample counts differ");
        if (Math.max(width, height) > device.limits.maxTextureDimension2D)
          throw new RangeError("Camera exceeds device dimensions");
        const output = prepareTarget(width, height);
        native ??= new NativeRenderer(new Gpu(device, samples));
        native.bundling.allowed = camera.bundle_draws;
        native.may_merge = camera.draw_together;
        native.capture(
          camera,
          roots,
          Camera.get_attachments(
            camera.background,
            (msaa ?? output.target).createView(),
            output.stencil.createView(),
            msaa ? output.target.createView() : undefined,
          ),
        );
        const encoder = device.createCommandEncoder();
        encoder.copyTextureToTexture(
          { texture: output.target },
          { texture: context.getCurrentTexture() },
          [width, height],
        );
        device.queue.submit([encoder.finish()]);
      },
      render(frame) {
        check();
        validate(frame, device.limits.maxTextureDimension2D);
        if (frame.samples !== undefined && (frame.samples || 1) !== samples)
          throw new RangeError(
            "Frame sample count differs from WebGPU pipeline; pass {samples: camera.samples} to createRenderer",
          );
        const { draws, uploads, bytes } = plan(
          frame,
          device.limits.maxBufferSize,
          device.limits.maxTextureDimension2D,
        );
        const { width, height } = frame;
        const dots = packDots(frame, device.limits.maxBufferSize);
        fractalPass.begin(draws.filter((draw) => draw.kind === "fractal"));
        const output = prepareTarget(width, height);
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass(
          Camera.get_attachments(
            frame.background,
            (msaa ?? output.target).createView(),
            output.stencil.createView(),
            msaa ? output.target.createView() : undefined,
          ),
        );
        device.queue.writeBuffer(size, 0, new Float32Array([width, height]));
        if (dots.length) {
          if (!buffer || buffer.size < dots.byteLength) {
            bundling.invalidate();
            buffer?.destroy();
            buffer = device.createBuffer({
              size: dots.byteLength,
              usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
            });
          }

          device.queue.writeBuffer(buffer, 0, dots);
        }
        if (bytes) {
          if (!vectors || vectors.size < bytes) {
            bundling.invalidate();
            vectors?.destroy();
            vectors = device.createBuffer({
              size: bytes,
              usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
            });
          }
          let offset = 0;
          for (const data of uploads) {
            device.queue.writeBuffer(vectors, offset, data);
            offset += data.byteLength;
          }
        }
        texturePass.begin();
        try {
          // Texture and fractal passes allocate dynamic bindings. Keep the
          // entire pass direct in that case so ordering is preserved.
          bundling.allowed =
            frame.bundle_draws !== false &&
            draws.length > 0 &&
            !draws.some((d) => d.kind === "texture" || d.kind === "fractal");
          if (!bundling.allowed || !sameDraws(previous, draws))
            bundling.invalidate();
          previous = bundling.allowed ? draws : [];
          const record = (
            commands: GPURenderPassEncoder | GPURenderBundleEncoder,
          ) => {
            for (const draw of draws) {
              if (draw.kind === "fractal") {
                fractalPass.draw(pass, draw);
                continue;
              }
              if (draw.kind === "texture") {
                texturePass.draw(pass, draw);
                continue;
              }
              const { kind, first, count, depth_test } = draw;
              if (kind === "dots") {
                if (!buffer) throw Error("Missing dot buffer");
                commands.setPipeline(depth_test ? less : always);
                commands.setBindGroup(0, group);
                commands.setVertexBuffer(0, buffer);
                commands.draw(6, count, 0, first);
              } else {
                if (!vectors) throw Error("Missing vector buffer");
                commands.setPipeline(
                  (depth_test ? pipelines.less : pipelines.always)[kind],
                );
                commands.setBindGroup(0, group);
                commands.setVertexBuffer(0, vectors);
                commands.draw(count, 1, first);
              }
            }
          };
          const bundle = bundling.take(() => {
            const recorder = device.createRenderBundleEncoder({
              colorFormats: [format],
              depthStencilFormat: depthState(false).format,
              sampleCount: samples,
            });
            record(recorder);
            return recorder.finish();
          });
          if (bundle) pass.executeBundles([bundle]);
          else record(pass);
          pass.end();
          encoder.copyTextureToTexture(
            { texture: output.target },
            { texture: context.getCurrentTexture() },
            [width, height],
          );
          device.queue.submit([encoder.finish()]);
        } finally {
          texturePass.end();
        }
      },
      async read() {
        check();
        if (!target) throw Error("No rendered frame");
        const { width, height } = target;
        const pitch = Math.ceil(width / 64) * 256;
        if (pitch * height > device.limits.maxBufferSize)
          throw RangeError("Readback exceeds device limit");
        const staging = device.createBuffer({
          size: pitch * height,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });
        try {
          const encoder = device.createCommandEncoder();
          encoder.copyTextureToBuffer(
            { texture: target },
            { buffer: staging, bytesPerRow: pitch },
            [width, height],
          );
          device.queue.submit([encoder.finish()]);
          await staging.mapAsync(GPUMapMode.READ);
          check();
          const pixels = new Uint8Array(staging.getMappedRange());
          const rows = new Uint8Array(width * height * 4);
          for (let i = 0; i < height; i++)
            rows.set(
              pixels.subarray(i * pitch, i * pitch + width * 4),
              i * width * 4,
            );
          return rows;
        } finally {
          staging.destroy();
        }
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

/**
 * Requires exclusive canvas ownership until disposal. Canvas dimensions are
 * managed by render(). Recreate on a fresh canvas after loss. WebGPU submits
 * asynchronously; await read() for a completed snapshot before disposing.
 */
export function createRenderer(
  canvas: HTMLCanvasElement,
  backend: "webgpu",
  options?: { samples?: 0 | 1 | 4 },
): Promise<WebGPURenderer>;
export function createRenderer(
  canvas: HTMLCanvasElement,
  backend: "webgl2" | "webgpu",
  options?: { samples?: 0 | 1 | 4 },
): Promise<Renderer>;
export async function createRenderer(
  canvas: HTMLCanvasElement,
  backend: "webgl2" | "webgpu",
  { samples = 0 }: { samples?: 0 | 1 | 4 } = {},
): Promise<Renderer> {
  if (![0, 1, 4].includes(samples))
    throw new RangeError("Expected 0, 1 or 4 samples");
  if (backend === "webgl2") return webgl(canvas, samples);
  if (backend === "webgpu") return webgpu(canvas, samples || 1);
  throw Error("Unsupported renderer");
}

export interface FrameSink {
  write(bytes: Uint8Array): void | Promise<void>;
}
/** Ordered, bounded readback. The caller owns the renderer and sink and must
 * await every send and drain before closing either. */
export class FrameStream {
  private waiting: Promise<Uint8Array>[] = [];
  private busy = false;
  private failed = false;
  asked = 0;
  constructor(
    readonly renderer: Pick<Renderer, "read" | "render">,
    readonly sink: FrameSink,
    readonly behind = 1,
  ) {
    if (!Number.isSafeInteger(behind) || behind < 0 || behind > 32)
      throw new RangeError("Expected 0..32 pending frames");
  }
  private async operation(body: () => Promise<void>) {
    if (this.busy || this.failed) throw new Error("FrameStream busy or failed");
    this.busy = true;
    try {
      await body();
    } catch (error) {
      this.failed = true;
      await Promise.allSettled(this.waiting.splice(0));
      throw error;
    } finally {
      this.busy = false;
    }
  }
  private async flushOne() {
    const pending = this.waiting.shift();
    if (!pending) throw new RangeError("No pending frame");
    await this.sink.write(await pending);
  }
  send(frame?: Frame) {
    return this.operation(async () => {
      if (frame) this.renderer.render(frame);
      const pixels = this.renderer.read();
      // Observe early device-loss rejections while earlier frames are draining.
      void Promise.allSettled([pixels]);
      this.waiting.push(pixels);
      this.asked++;
      if (this.waiting.length > this.behind) await this.flushOne();
    });
  }
  async cancel() {
    if (this.busy)
      throw new Error("Await the outstanding operation before cancellation");
    this.failed = true;
    await Promise.allSettled(this.waiting.splice(0));
  }
  write_oldest() {
    return this.operation(() => this.flushOne());
  }
  drain() {
    return this.operation(async () => {
      while (this.waiting.length) await this.flushOne();
    });
  }
}

// Keep the structural Renderer type for existing frame sinks; the value is
// the constructible ManimGL-style renderer for a caller-owned WebGPU device.
export { NativeRenderer } from "./native-renderer.js";
export const Renderer = NativeRenderer;
