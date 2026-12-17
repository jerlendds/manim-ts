import { SharedBuffer } from "./gpu-state.js";
import { FRACTAL_FLOATS, type FractalCommand } from "../mobject/fractals.js";
import {
  fractalVertex,
  fractalFragment,
  fractalWGSL,
} from "../shaders/fractal-shaders.js";
import { colorTarget, depthState } from "./passes.js";
import { link } from "./texture-gl.js";

export function fractalGL(gl: WebGL2RenderingContext) {
  const program = gl.createProgram();
  if (!program) throw new Error("Fractal program allocation failed");
  try {
    link(gl, program, fractalVertex, fractalFragment, "Plane fractals");
    const uniforms = gl.getUniformLocation(program, "u[0]");
    if (!uniforms) throw new Error("Missing fractal parameters");
    return {
      draw(command: FractalCommand) {
        gl.useProgram(program);
        gl.bindVertexArray(null);
        gl.uniform4fv(uniforms, command.data);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      },
      dispose() {
        gl.deleteProgram(program);
      },
    };
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  }
}

export async function fractalGPU(device: GPUDevice, samples = 1) {
  const bytes = FRACTAL_FLOATS * 4;
  const alignment = device.limits.minUniformBufferOffsetAlignment;
  const stride = Math.ceil(bytes / alignment) * alignment;
  const module = device.createShaderModule({
    label: "Plane fractals",
    code: fractalWGSL,
  });
  const binding = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: {
          type: "uniform",
          hasDynamicOffset: true,
          minBindingSize: bytes,
        },
      },
    ],
  });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [binding] });
  const pipeline = (depth: boolean) =>
    device.createRenderPipelineAsync({
      multisample: { count: samples },
      label: "Plane fractals",
      layout,
      vertex: { module, entryPoint: "vs" },
      fragment: { module, entryPoint: "fs", targets: [colorTarget] },
      depthStencil: depthState(depth),
    });
  const [always, less] = await Promise.all([pipeline(false), pipeline(true)]);
  const blocks = new SharedBuffer(
    device,
    binding,
    GPUBufferUsage.UNIFORM,
    alignment,
    stride * 2,
  );
  let offset = 0;
  return {
    begin(commands: Iterable<FractalCommand>) {
      blocks.reset();
      offset = 0;
      for (const command of commands)
        blocks.put(blocks.claim(bytes), command.data);
      blocks.upload();
    },
    draw(pass: GPURenderPassEncoder, command: FractalCommand) {
      if (!blocks.bind_group || offset + bytes > blocks.used)
        throw new Error("Missing fractal uniform slot");
      pass.setPipeline(command.depth_test ? less : always);
      pass.setBindGroup(0, blocks.bind_group, [offset]);
      pass.draw(6);
      offset += stride;
    },
    dispose() {
      blocks.dispose();
    },
  };
}
