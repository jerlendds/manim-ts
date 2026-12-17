// WebGPU declarations absent from the TypeScript 7 DOM library. The library
// already declares the WebGPU interfaces (GPUDevice, GPUCanvasContext, ...);
// @webgpu/types conflicts with those, so only the gaps are declared here.
// Values follow https://www.w3.org/TR/webgpu/. Remove entries once lib.dom
// provides them (a duplicate declaration error will say so).

interface HTMLCanvasElement {
  getContext(contextId: "webgpu"): GPUCanvasContext | null;
}
interface OffscreenCanvas {
  getContext(contextId: "webgpu"): GPUCanvasContext | null;
}

declare var GPUBufferUsage: {
  readonly MAP_READ: GPUFlagsConstant;
  readonly MAP_WRITE: GPUFlagsConstant;
  readonly COPY_SRC: GPUFlagsConstant;
  readonly COPY_DST: GPUFlagsConstant;
  readonly INDEX: GPUFlagsConstant;
  readonly VERTEX: GPUFlagsConstant;
  readonly UNIFORM: GPUFlagsConstant;
  readonly STORAGE: GPUFlagsConstant;
  readonly INDIRECT: GPUFlagsConstant;
  readonly QUERY_RESOLVE: GPUFlagsConstant;
};
declare var GPUTextureUsage: {
  readonly COPY_SRC: GPUFlagsConstant;
  readonly COPY_DST: GPUFlagsConstant;
  readonly TEXTURE_BINDING: GPUFlagsConstant;
  readonly STORAGE_BINDING: GPUFlagsConstant;
  readonly RENDER_ATTACHMENT: GPUFlagsConstant;
};
declare var GPUShaderStage: {
  readonly VERTEX: GPUFlagsConstant;
  readonly FRAGMENT: GPUFlagsConstant;
  readonly COMPUTE: GPUFlagsConstant;
};
declare var GPUMapMode: {
  readonly READ: GPUFlagsConstant;
  readonly WRITE: GPUFlagsConstant;
};
declare var GPUColorWrite: {
  readonly RED: GPUFlagsConstant;
  readonly GREEN: GPUFlagsConstant;
  readonly BLUE: GPUFlagsConstant;
  readonly ALPHA: GPUFlagsConstant;
  readonly ALL: GPUFlagsConstant;
};
