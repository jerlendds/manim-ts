import { PipelineState } from "./gpu-state.js";
import { validateFractal, type FractalCommand } from "../mobject/fractals.js";
// Geometry is already expanded in clip coordinates. Count and cover must
// rasterize *identical* geometry with the same curve-discard predicate.
import type { Frame } from "../camera/camera.js";

import { validateTexture, type TextureCommand } from "./texture.js";
type PassKind = "surface" | "count" | "border" | "cover" | "stroke";
type Range = { first: number; count: number };
type Draw =
  | FractalCommand
  | TextureCommand
  | (Range & { kind: PassKind | "dots"; depth_test?: boolean });
export const vertexBytes = 64;

/** Offsets for vector draws count vertices, while dot draws count instances. */
export function plan(
  frame: Frame,
  maxBytes: number,
  maxTextureSize = Infinity,
) {
  const draws: Draw[] = [];
  const uploads: Float32Array<ArrayBuffer>[] = [];
  let bytes = 0,
    fractals = 0;
  function append(
    data: Float32Array<ArrayBuffer>,
    type: "fill" | "stroke" | "surface",
    clipped = false,
  ): Range {
    const stride = clipped ? 16 : 12;
    if (
      !(data instanceof Float32Array) ||
      data.length % (3 * stride) ||
      !data.every(Number.isFinite)
    )
      throw new RangeError("Malformed vector triangles");
    for (let i = 10; i < data.length; i += 3 * stride) {
      const mode = data[i];
      if (
        (type === "surface"
          ? mode !== 3
          : type === "stroke"
            ? mode !== 2
            : mode !== 0 && mode !== 1) ||
        data[i + stride] !== mode ||
        data[i + 2 * stride] !== mode
      )
        throw new RangeError("Invalid vector triangle mode");
    }
    const first = bytes / vertexBytes;
    const count = data.length / stride;
    bytes += count * vertexBytes;
    if (bytes > maxBytes)
      throw new RangeError("Vector upload exceeds device limit");
    if (count) {
      if (clipped) uploads.push(data);
      else {
        const upload = new Float32Array(count * 16);
        for (let i = 0; i < count; i++)
          upload.set(data.subarray(i * 12, i * 12 + 12), i * 16);
        uploads.push(upload);
      }
    }
    return { first, count };
  }
  const n = frame.dots.length / 16;
  if (!frame.commands) {
    if (n) draws.push({ kind: "dots", first: 0, count: n });
  } else
    for (const command of frame.commands) {
      const { depth_test } = command;
      if (depth_test !== undefined && typeof depth_test !== "boolean")
        throw new TypeError("Invalid depth test");
      if (command.kind === "fractal") {
        validateFractal(command.data);
        if (++fractals * command.data.byteLength > maxBytes)
          throw new RangeError("Excess fractal data");
        draws.push(command);
      } else if (command.kind === "texture") {
        validateTexture(command, maxBytes, maxTextureSize);
        if (command.triangles.length) draws.push(command);
      } else if (command.kind === "dots") {
        const { first, count } = command;
        if (
          !Number.isSafeInteger(first) ||
          !Number.isSafeInteger(count) ||
          first < 0 ||
          count < 0 ||
          first + count > n
        )
          throw new RangeError("Invalid dot draw range");
        if (count) draws.push(command);
      } else if (command.kind === "surface") {
        const range = append(
          command.triangles,
          "surface",
          command.clipDistances,
        );
        if (range.count) draws.push({ kind: "surface", ...range, depth_test });
      } else if (command.kind === "vector") {
        const fill = append(command.fill, "fill", command.clipDistances);
        const border = append(command.border, "stroke", command.clipDistances);
        const stroke = append(command.stroke, "stroke", command.clipDistances);
        if (stroke.count && command.stroke_behind)
          draws.push({ kind: "stroke", ...stroke, depth_test });
        if (fill.count) draws.push({ kind: "count", ...fill });
        if (border.count) draws.push({ kind: "border", ...border, depth_test });
        if (fill.count) draws.push({ kind: "cover", ...fill, depth_test });
        if (stroke.count && !command.stroke_behind)
          draws.push({ kind: "stroke", ...stroke, depth_test });
      } else throw new TypeError("Unsupported draw command");
    }
  return { draws, uploads, bytes, fractals };
}

// Some rasterizers interpolate from subpixel-snapped triangle vertices.
// Pass through the original clip xy. Multiplying the interpolated values by
// reciprocal w gives affine planes for both projected xy and (uv/w, 1/w).
// Invert the projected xy Jacobian at the actual pixel center and evaluate
// these planes there. Keep native interpolation for singular or grazing
// triangles: this only corrects subpixel errors (<1/8 pixel), never coverage.
// Correct only strokes displaced more than 1/256 pixel (one 8-bit
// subpixel step); leave fine-grid interpolation and winding tests native.
// Do this before discard so derivative quads are intact on both backends.
export const vectorVertex = `#version 300 es
layout(location=0) in vec4 clip;
layout(location=1) in vec4 rgba;
layout(location=2) in vec4 params;
layout(location=3) in vec4 distances;
out vec4 cuts;
out vec4 color;
out vec2 uv;
out vec2 projected;
flat out float mode;
void main() {
  gl_Position=vec4(clip.xy,2.*clip.z-clip.w,clip.w);
  cuts=distances;
  color=rgba;
  uv=params.xy;
  projected=clip.xy;
  mode=params.z;
}`;
export const vectorFragment = `#version 300 es
precision highp float;
in vec4 color;
in vec4 cuts;
in vec2 uv;
in vec2 projected;
uniform vec2 size;
flat in float mode;
out vec4 result;
void main(){
  vec2 p=(projected*gl_FragCoord.w+1.)*(0.5*size);
  vec2 x=dFdx(p), y=dFdy(p), delta=gl_FragCoord.xy-p;
  float det=x.x*y.y-x.y*y.x;
  vec3 plane=vec3(uv,1.)*gl_FragCoord.w;
  vec3 dx=dFdx(plane),dy=dFdy(plane);
  vec2 coord=uv;
  if(mode==2. && abs(det)>1e-4 && max(abs(delta.x),abs(delta.y))>1./256.){
    vec2 offset=vec2(delta.x*y.y-delta.y*y.x,delta.y*x.x-delta.x*x.y)/det;
    vec3 samplePlane=plane+offset.x*dx+offset.y*dy;
    if(max(abs(offset.x),abs(offset.y))<0.125 && samplePlane.z>0.)coord=samplePlane.xy/samplePlane.z;
  }
  if(any(lessThan(cuts,vec4(0.))))discard;
  if((mode<2. && color.a==0.) || (mode==1. && coord.y<coord.x*coord.x)) discard;
  result=color;
  if(mode==2.) result.a*=1.-smoothstep(-0.5,0.5,abs(coord.x)-coord.y);
}`;

/** VDrawing.draw_fill: stencil counts signed winding, then is consumed once. */
export function glPass(gl: WebGL2RenderingContext, kind: PassKind) {
  const color = kind !== "count";
  gl.colorMask(color, color, color, color);
  if (kind === "stroke" || kind === "surface") {
    gl.disable(gl.STENCIL_TEST);
    return;
  }
  gl.enable(gl.STENCIL_TEST);
  if (kind === "count") {
    gl.stencilFunc(gl.ALWAYS, 0, 255);
    gl.stencilOpSeparate(gl.FRONT, gl.KEEP, gl.INCR_WRAP, gl.INCR_WRAP);
    gl.stencilOpSeparate(gl.BACK, gl.KEEP, gl.DECR_WRAP, gl.DECR_WRAP);
  } else {
    const op = kind === "cover" ? gl.ZERO : gl.KEEP;
    gl.stencilFunc(kind === "cover" ? gl.NOTEQUAL : gl.EQUAL, 0, 255);
    gl.stencilOp(gl.KEEP, op, op);
  }
}

const vectorCode = `
@group(0) @binding(0) var<uniform> size: vec2f;
struct Out {
 @builtin(position) clip:vec4f,
 @location(0) color:vec4f,
 @location(1) uv:vec2f,
 @location(2) @interpolate(flat) mode:f32,
 @location(3) projected:vec2f,
 @location(4) cuts:vec4f,
}
@vertex fn vs(@location(0) clip:vec4f,@location(1) color:vec4f,@location(2) params:vec4f,@location(3) cuts:vec4f)->Out{
 return Out(clip,color,params.xy,params.z,clip.xy,cuts);
}
@fragment fn fs(v:Out)->@location(0) vec4f {
 let p=(v.projected*v.clip.w*vec2f(1.,-1.)+vec2f(1.))*(0.5*size);
 let x=dpdx(p);let y=dpdy(p);let delta=v.clip.xy-p;
 let det=x.x*y.y-x.y*y.x;
 let plane=vec3f(v.uv,1.)*v.clip.w;
 let dx=dpdx(plane);let dy=dpdy(plane);
 var coord=v.uv;
 if(v.mode==2. && abs(det)>1e-4 && max(abs(delta.x),abs(delta.y))>1./256.){
   let offset=vec2f(delta.x*y.y-delta.y*y.x,delta.y*x.x-delta.x*x.y)/det;
   let samplePlane=plane+offset.x*dx+offset.y*dy;
   if(max(abs(offset.x),abs(offset.y))<0.125 && samplePlane.z>0.){coord=samplePlane.xy/samplePlane.z;}
 }
 if(any(v.cuts<vec4f(0.))){discard;}
 if((v.mode<2. && v.color.a==0.) || (v.mode==1. && coord.y<coord.x*coord.x)){discard;}
 var color=v.color;
 if(v.mode==2.){color.a*=1.-smoothstep(-0.5,0.5,abs(coord.x)-coord.y);}
 return color;
}`;

export const colorTarget: GPUColorTargetState = {
  format: "rgba8unorm",
  blend: {
    color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
    alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
  },
};
// pipeline.py: even unchecked draws write depth. Only winding count opts out.
export function depthState(test: boolean, write = true): GPUDepthStencilState {
  return new PipelineState(test, write).depth_stencil_descriptor();
}

export async function vectorPipelines(
  device: GPUDevice,
  layout: GPUPipelineLayout,
  samples = 1,
) {
  const module = device.createShaderModule({
    label: "quadratic fill and stroke",
    code: vectorCode,
  });
  async function pipeline(
    label: PassKind,
    test: boolean,
    front: GPUStencilFaceState,
    back = front,
  ) {
    const state = new PipelineState(test, label !== "count", label !== "count");
    return device.createRenderPipelineAsync({
      multisample: { count: samples },
      label,
      layout,
      vertex: {
        module,
        entryPoint: "vs",
        buffers: [
          {
            arrayStride: vertexBytes,
            attributes: [
              { shaderLocation: 0, offset: 0, format: "float32x4" },
              { shaderLocation: 1, offset: 16, format: "float32x4" },
              { shaderLocation: 2, offset: 32, format: "float32x4" },
              { shaderLocation: 3, offset: 48, format: "float32x4" },
            ],
          },
        ],
      },
      fragment: {
        module,
        entryPoint: "fs",
        targets: [
          {
            ...colorTarget,
            writeMask: state.color_write_mask(),
          },
        ],
      },
      depthStencil: {
        ...state.depth_stencil_descriptor(),
        stencilFront: front,
        stencilBack: back,
      },
    });
  }
  const winding = pipeline(
    "count",
    false,
    { passOp: "increment-wrap", depthFailOp: "increment-wrap" },
    { passOp: "decrement-wrap", depthFailOp: "decrement-wrap" },
  );
  async function variant(test: boolean) {
    const [count, border, cover, stroke] = await Promise.all([
      winding,
      pipeline("border", test, { compare: "equal" }),
      pipeline("cover", test, {
        compare: "not-equal",
        passOp: "zero",
        depthFailOp: "zero",
      }),
      pipeline("stroke", test, {}),
    ]);
    return { count, border, cover, stroke, surface: stroke };
  }
  const [always, less] = await Promise.all([variant(false), variant(true)]);
  return { always, less };
}
