import { RasterImage } from "../mobject/types/image.js";

// WebGL 2 and WebGPU both support at least 256 array layers. Page larger
// clips rather than rejecting a compact clip with many tiny frames.
export const TEXTURE_PAGE_LAYERS = 256;
export class TexturePage {
  readonly width: number;
  readonly height: number;
  readonly layers: readonly RasterImage[];
  constructor(layers: readonly RasterImage[]) {
    const first = layers[0];
    if (!(first instanceof RasterImage) || layers.length > TEXTURE_PAGE_LAYERS)
      throw new RangeError("Expected 1..256 image layers");
    this.width = first.width;
    this.height = first.height;
    if (this.width * this.height * layers.length * 4 > 64_000_000)
      throw new RangeError("Texture page exceeds 64 MB");
    for (const layer of layers) {
      if (
        !(layer instanceof RasterImage) ||
        layer.width !== this.width ||
        layer.height !== this.height
      )
        throw new RangeError("Expected uniform RGBA layer dimensions");
    }
    this.layers = Object.freeze([...layers]);
    Object.freeze(this);
  }
  at(index: number) {
    const layer = this.layers[index];
    if (!Number.isInteger(index) || !layer)
      throw new RangeError("Texture layer out of bounds");
    return layer;
  }
}
export type TextureKey = RasterImage | TexturePage;
export function layersOf(key: TextureKey): readonly RasterImage[] {
  return key instanceof TexturePage ? key.layers : [key];
}
const pages = new WeakMap<readonly RasterImage[], Map<number, TexturePage>>();
export function pageAt(stack: readonly RasterImage[], index: number) {
  if (!Number.isInteger(index) || index < 0 || index >= stack.length)
    throw new RangeError("Invalid frame index");
  if (!Object.isFrozen(stack))
    throw new TypeError("A texture snapshot requires immutable layers");
  const first = stack[0];
  if (!first) throw new RangeError("Empty texture stack");
  const capacity = Math.min(
    TEXTURE_PAGE_LAYERS,
    Math.floor(64_000_000 / (first.width * first.height * 4)),
  );
  if (!capacity) throw new RangeError("Frame exceeds a texture page");
  const start = index - (index % capacity);
  let cache = pages.get(stack);
  if (!cache) {
    cache = new Map();
    pages.set(stack, cache);
  }
  let page = cache.get(start);
  if (!page) {
    page = new TexturePage(stack.slice(start, start + capacity));
    cache.set(start, page);
  }
  return { page, layer: index - start };
}
