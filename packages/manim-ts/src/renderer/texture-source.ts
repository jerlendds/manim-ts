import type { RasterImage } from "../mobject/types/image.js";
import { type Gpu, stack_view } from "./gpu.js";
import type { TextureKind } from "./shader-source.js";

export abstract class TextureSource {
  abstract sharing_key(): unknown;
  kind(): TextureKind {
    return "2d";
  }
  abstract realize(gpu: Gpu): Texture;
  copy(): TextureSource {
    return this;
  }
}
export class ImageFile extends TextureSource {
  constructor(readonly path: string | RasterImage) {
    super();
  }
  sharing_key() {
    return this.path;
  }
  realize(gpu: Gpu) {
    return new Texture(this, gpu.texture(this.path).createView());
  }
}
const sources = new WeakMap<RasterImage, ImageFile>();
export function imageSource(image: RasterImage) {
  let source = sources.get(image);
  if (!source) {
    source = new ImageFile(image);
    sources.set(image, source);
  }
  return source;
}
export class Texture {
  constructor(
    readonly source: TextureSource,
    readonly view: GPUTextureView,
  ) {}
  accepts(source: TextureSource) {
    return source === this.source;
  }
  refresh(): void {}
  dispose(): void {}
}
interface Stack extends TextureSource {
  readonly layers: readonly RasterImage[];
  readonly version: number;
}
export class LayeredTexture extends Texture {
  declare readonly source: Stack;
  readonly texture: GPUTexture;
  private version = -1;
  constructor(
    source: Stack,
    readonly gpu: Gpu,
  ) {
    const texture = gpu.layer_texture(source.layers);
    super(source, stack_view(texture));
    this.texture = texture;
  }
  override accepts(source: TextureSource) {
    const { layers } = this.source;
    return (
      source === this.source &&
      layers.length === this.texture.depthOrArrayLayers &&
      layers[0]?.width === this.texture.width &&
      layers[0]?.height === this.texture.height
    );
  }
  override refresh() {
    if (this.version === this.source.version) return;
    this.gpu.write_layers(this.texture, this.source.layers);
    this.version = this.source.version;
  }
  override dispose() {
    this.texture.destroy();
  }
}
