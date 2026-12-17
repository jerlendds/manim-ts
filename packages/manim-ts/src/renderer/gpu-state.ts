// manimlib/renderer/{pipeline,shared_buffer}.py. Device and layout are borrowed.
type Ops = readonly [
  GPUStencilOperation,
  GPUStencilOperation,
  GPUStencilOperation,
];
const keep: Ops = ["keep", "keep", "keep"];
export class PipelineState {
  constructor(
    readonly depth_test: boolean | null = null,
    readonly depth_write = true,
    readonly color_write = true,
    readonly stencil_compare: GPUCompareFunction = "always",
    readonly stencil_ops: readonly [Ops, Ops] = [keep, keep],
  ) {
    this.stencil_ops = Object.freeze([
      Object.freeze([...stencil_ops[0]] as const),
      Object.freeze([...stencil_ops[1]] as const),
    ] as const);
    Object.freeze(this);
  }
  resolved(depth_test: boolean) {
    return this.depth_test === null
      ? new PipelineState(
          depth_test,
          this.depth_write,
          this.color_write,
          this.stencil_compare,
          this.stencil_ops,
        )
      : this;
  }
  depth_stencil_descriptor(): GPUDepthStencilState {
    const face = ([failOp, depthFailOp, passOp]: Ops): GPUStencilFaceState => ({
      compare: this.stencil_compare,
      failOp,
      depthFailOp,
      passOp,
    });
    return {
      format: "depth24plus-stencil8",
      depthWriteEnabled: this.depth_write,
      depthCompare: this.depth_test ? "less" : "always",
      stencilReadMask: 0xff,
      stencilWriteMask: 0xff,
      stencilFront: face(this.stencil_ops[0]),
      stencilBack: face(this.stencil_ops[1]),
    };
  }
  color_write_mask() {
    return this.color_write ? 15 : 0;
  }
}
/** Call reset/claim/put/upload before recording a pass. Claim may replace the
 * buffer and bind group. Byte offsets are frame-local; disposal is terminal. */
export class SharedBuffer {
  private bytes = new Uint8Array(0);
  private start = -1;
  private end = 0;
  private closed = false;
  private resource?: GPUBuffer;
  private group?: GPUBindGroup;
  private cursor = 0;
  private span: number;
  get used() {
    return this.cursor;
  }
  get capacity() {
    return this.bytes.length;
  }
  get window() {
    return this.span;
  }
  get bind_group() {
    return this.group;
  }
  get buffer() {
    return this.resource;
  }
  constructor(
    private readonly device: GPUDevice,
    private readonly layout: GPUBindGroupLayout,
    private readonly usage: GPUBufferUsageFlags,
    readonly alignment: number,
    readonly first_capacity: number,
    private readonly onRebind?: () => void,
  ) {
    if (
      ![alignment, first_capacity].every(
        (n) =>
          Number.isSafeInteger(n) &&
          n > 0 &&
          n % 4 === 0 &&
          n <= device.limits.maxBufferSize,
      )
    )
      throw new RangeError("Invalid shared buffer layout");
    this.span = alignment;
  }
  private check() {
    if (this.closed) throw new Error("Shared buffer disposed");
  }
  reset() {
    this.check();
    this.cursor = 0;
  }
  claim(nbytes: number) {
    this.check();
    if (!Number.isSafeInteger(nbytes) || nbytes < 0)
      throw new RangeError("Invalid claim size");
    const size = Math.ceil(nbytes / this.alignment) * this.alignment;
    const offset = this.cursor,
      next = offset + size,
      span = Math.max(this.span, size);
    const limit =
      this.usage & GPUBufferUsage.UNIFORM
        ? this.device.limits.maxUniformBufferBindingSize
        : this.device.limits.maxStorageBufferBindingSize;
    if (span > limit || next + span > this.device.limits.maxBufferSize)
      throw new RangeError("Shared buffer exceeds device limits");
    const grew = this.grow_to(next + span);
    if (grew || span !== this.span || !this.group) this.make_bindings(span);
    this.cursor = next;
    return offset;
  }
  grow_to(needed: number) {
    this.check();
    const limit = this.device.limits.maxBufferSize;
    if (!Number.isSafeInteger(needed) || needed < 0 || needed > limit)
      throw new RangeError("Invalid buffer capacity");
    let capacity = this.capacity || this.first_capacity;
    while (capacity < needed) capacity = Math.min(capacity * 2, limit);
    if (capacity === this.capacity) return false;
    const data = new Uint8Array(capacity);
    data.set(this.bytes);
    const buffer = this.device.createBuffer({
      size: capacity,
      usage: this.usage | GPUBufferUsage.COPY_DST,
    });
    this.resource?.destroy();
    this.resource = buffer;
    this.group = undefined;
    // A replacement GPU buffer has none of the retained CPU records.
    this.end = this.bytes.byteLength;
    this.bytes = data;
    this.start = 0;

    return true;
  }
  make_bindings(span = this.span) {
    this.check();
    if (
      !this.resource ||
      span > this.capacity ||
      span < this.span ||
      span % this.alignment !== 0
    )
      throw new RangeError("Invalid shared binding window");
    this.group = this.device.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: this.resource, size: span } },
      ],
    });
    this.span = span;
    this.onRebind?.();
  }
  put(offset: number, source: ArrayBufferView, record_size = 0, repeats = 0) {
    this.check();
    const end = offset + source.byteLength + repeats * record_size;
    if (
      ![offset, record_size, repeats, end].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      ) ||
      end > this.used ||
      record_size > source.byteLength ||
      (repeats && record_size === 0)
    )
      throw new RangeError("Invalid shared buffer write");
    const input = new Uint8Array(
      source.buffer,
      source.byteOffset,
      source.byteLength,
    );
    this.bytes.set(input, offset);
    for (let i = 0; i < repeats; i++)
      this.bytes.set(
        input.subarray(input.length - record_size),
        offset + input.length + i * record_size,
      );
    this.start = this.start < 0 ? offset : Math.min(offset, this.start);
    this.end = Math.max(end, this.end);
  }
  upload() {
    this.check();
    if (this.start < 0) return;
    if (!this.resource) throw new Error("No shared GPU allocation");
    const start = 4 * Math.floor(this.start / 4),
      end = 4 * Math.ceil(this.end / 4);
    if (end > start)
      this.device.queue.writeBuffer(
        this.resource,
        start,
        this.bytes,
        start,
        end - start,
      );
    this.start = -1;
    this.end = 0;
  }
  matching_claims() {
    this.check();
    if (this.used % this.span)
      throw new RangeError("Expected fixed-size blocks");
    return Array.from(
      { length: this.used / this.span },
      (_, i) =>
        i > 0 &&
        this.bytes
          .subarray(i * this.span, (i + 1) * this.span)
          .every((b, j) => b === this.bytes[(i - 1) * this.span + j]),
    );
  }
  dispose() {
    this.closed = true;
    this.resource?.destroy();
    this.resource = undefined;
    this.group = undefined;
    this.bytes = new Uint8Array(0);
  }
}

// renderer.py: record only after two consecutive unchanged frames.
export class Bundling<T = GPURenderBundle> {
  bundle?: T;
  settled = 0;
  stale = true;
  constructor(public allowed = true) {}
  invalidate() {
    this.stale = true;
  }
  take(make: () => T) {
    if (this.stale) {
      this.stale = false;
      this.settled = 0;
      this.bundle = undefined;
    } else if (++this.settled >= 2 && this.allowed) {
      this.bundle ??= make();
    }
    return this.bundle;
  }
}
