// image.wgsl / textured_surface.wgsl lowered to a shared GLSL ES program.
import { layersOf, type TextureKey } from "./texture-page.js";
import type { TextureCommand } from "./texture.js";

const vertex = `#version 300 es
layout(location=0) in vec4 clip;
layout(location=1) in vec4 pointAndOpacity;
layout(location=2) in vec4 normal;
layout(location=3) in vec4 coords;
out vec4 world;
out vec3 unitNormal;
out vec2 uv;
void main(){
  gl_Position=vec4(clip.xy,2.*clip.z-clip.w,clip.w);
  world=pointAndOpacity;
  unitNormal=normal.xyz;
  uv=coords.xy;
}`;

const fragment = `#version 300 es
precision highp float;
uniform highp sampler2DArray lightMap;
uniform highp float layerIndex;
uniform highp sampler2DArray darkMap;
uniform bool surface;
uniform bool dual;
uniform vec3 lightPosition;
uniform vec3 cameraPosition;
uniform vec3 shading;
uniform vec4 planes[4];
in vec4 world;
in vec3 unitNormal;
in vec2 uv;
out vec4 result;
void main(){
  vec4 color=texture(lightMap,vec3(uv,layerIndex));
  for(int i=0;i<4;i++)if(dot(planes[i],vec4(world.xyz,1.))<0.)discard;
  if(!surface){
    result=vec4(color.rgb,color.a*world.w);
    return;
  }
  // Deliberately use the interpolated normal as-is, just as in the WGSL.
  vec3 toLight=normalize(lightPosition-world.xyz);
  float facing=dot(toLight,unitNormal);
  if(dual){
    vec4 dark=texture(darkMap,vec3(uv,0.));
    color=mix(dark,color,smoothstep(-0.2,0.2,facing));
  }
  if(color.a==0.) discard;
  if(any(notEqual(shading,vec3(0.)))){
    vec3 toCamera=normalize(cameraPosition-world.xyz);
    float d=1.-dot(reflect(-toLight,unitNormal),toCamera);
    float shine=max(facing,0.)*shading.x+shading.y*exp(-3.*d*d);
    color.rgb=mix(color.rgb,vec3(1.),shine)*(1.-max(-facing,0.)*shading.z);
  }
  // On surfaces, sampled alpha is a cutout, not an opacity multiplier.
  result=vec4(color.rgb,world.w);
}`;

export function link(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  vs: string,
  fs: string,
  label: string,
) {
  for (const [stage, src] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ] as const) {
    const shader = gl.createShader(stage);
    if (!shader) throw Error("Shader allocation failed");
    try {
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
        throw Error(label + ": " + gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    } finally {
      gl.deleteShader(shader);
    }
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw Error(label + ": " + gl.getProgramInfoLog(program));
}

/** Context-local image identity cache. The owner calls end even on failed draws. */
export function textureGL(gl: WebGL2RenderingContext) {
  const program = gl.createProgram();
  const vao = gl.createVertexArray();
  const buffer = gl.createBuffer();
  const nearest = gl.createSampler();
  const linear = gl.createSampler();
  const cache = new Map<TextureKey, WebGLTexture>();
  const used = new Set<TextureKey>();
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const texture of cache.values()) gl.deleteTexture(texture);
    cache.clear();
    used.clear();
    gl.deleteSampler(nearest);
    gl.deleteSampler(linear);
    gl.deleteVertexArray(vao);
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
  }
  try {
    if (!program || !vao || !buffer || !nearest || !linear)
      throw Error("WebGL2 texture resources unavailable");
    const limit = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
    const maxLayers = Number(gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS));
    link(gl, program, vertex, fragment, "image/textured_surface");
    const uniform = (name: string) => {
      const location = gl.getUniformLocation(program, name);
      if (!location) throw Error("Missing texture uniform: " + name);
      return location;
    };
    const light = uniform("lightPosition"),
      camera = uniform("cameraPosition"),
      layerIndex = uniform("layerIndex"),
      planes = uniform("planes[0]"),
      shading = uniform("shading"),
      surface = uniform("surface"),
      dual = uniform("dual");
    gl.useProgram(program);
    gl.uniform1i(uniform("lightMap"), 0);
    gl.uniform1i(uniform("darkMap"), 1);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    for (let i = 0; i < 4; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 64, i * 16);
    }
    for (const sampler of [nearest, linear]) {
      const mode = sampler === nearest ? gl.NEAREST : gl.LINEAR;
      gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, mode);
      gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, mode);
      gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    function bind(unit: number, image: TextureKey, sampler: WebGLSampler) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindSampler(unit, sampler);
      const existing = cache.get(image);
      if (existing) {
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, existing);
      } else {
        const { width, height } = image;
        if (width > limit || height > limit)
          throw new RangeError(
            "Image exceeds WebGL2 texture size limit " + limit,
          );
        const texture = gl.createTexture();
        if (!texture) throw Error("WebGL2 texture allocation failed");
        try {
          gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
          // Typed RGBA rows are top-first: UV y=0 addresses the very first row.
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
          gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
          gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
          const layers = layersOf(image);
          if (layers.length > maxLayers)
            throw new RangeError("WebGL texture layer limit exceeded");
          gl.texStorage3D(
            gl.TEXTURE_2D_ARRAY,
            1,
            gl.RGBA8,
            width,
            height,
            layers.length,
          );
          for (const [index, layer] of layers.entries()) {
            gl.texSubImage3D(
              gl.TEXTURE_2D_ARRAY,
              0,
              0,
              0,
              index,
              width,
              height,
              1,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              layer.pixels(),
            );
          }
          const error = gl.getError();
          if (error !== gl.NO_ERROR)
            throw Error("WebGL2 texture upload failed: " + error);
          cache.set(image, texture);
        } catch (error) {
          gl.deleteTexture(texture);
          throw error;
        }
      }
      used.add(image);
    }
    return {
      dispose,
      begin() {
        if (disposed) throw Error("WebGL2 texture renderer disposed");
        used.clear();
      },
      end() {
        for (const [image, texture] of cache) {
          if (used.has(image)) continue;
          gl.deleteTexture(texture);
          cache.delete(image);
        }
      },
      draw(cmd: TextureCommand) {
        if (disposed) throw Error("WebGL2 texture renderer disposed");
        if (cmd.texture_filter !== "nearest" && cmd.texture_filter !== "linear")
          throw new RangeError("Invalid texture filter");
        const sampler = cmd.texture_filter === "nearest" ? nearest : linear;
        const source = cmd.stack?.page ?? cmd.image;
        bind(0, source, sampler);
        bind(1, cmd.dark_image ?? source, sampler);
        gl.useProgram(program);
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, cmd.triangles, gl.STREAM_DRAW);
        gl.uniform4fv(planes, cmd.clipPlanes ?? new Float32Array(16));
        gl.uniform3f(light, ...cmd.light);
        gl.uniform3f(camera, ...cmd.camera);
        gl.uniform3f(shading, ...cmd.shading);
        gl.uniform1f(layerIndex, cmd.stack?.layer ?? 0);
        gl.uniform1i(surface, Number(cmd.surface));
        gl.uniform1i(dual, Number(cmd.dark_image !== undefined));
        gl.drawArrays(gl.TRIANGLES, 0, cmd.triangles.length / 16);
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
