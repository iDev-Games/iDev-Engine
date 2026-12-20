/**
 * GPU timestamp profiler. Each "slot" is a begin/end pair attached to a pass.
 * Falls back to a no-op when the adapter lacks `timestamp-query`.
 */
export class GpuTimer {
  readonly enabled: boolean;
  /** Last measured duration per slot, in milliseconds. */
  readonly ms: number[];
  private querySet?: GPUQuerySet;
  private resolveBuf?: GPUBuffer;
  private readBuf?: GPUBuffer;
  private busy = false;
  private encoded = false;

  constructor(device: GPUDevice, private slots: number) {
    this.ms = new Array(slots).fill(0);
    this.enabled = device.features.has('timestamp-query');
    if (!this.enabled) return;
    const n = slots * 2;
    this.querySet = device.createQuerySet({ type: 'timestamp', count: n });
    this.resolveBuf = device.createBuffer({
      size: n * 8,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    });
    this.readBuf = device.createBuffer({
      size: n * 8,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
  }

  writes(slot: number) {
    if (!this.enabled) return undefined;
    return {
      querySet: this.querySet!,
      beginningOfPassWriteIndex: slot * 2,
      endOfPassWriteIndex: slot * 2 + 1,
    };
  }

  /** Call once per frame, after all timed passes were encoded and before finish(). */
  encodeResolve(encoder: GPUCommandEncoder) {
    this.encoded = false;
    if (!this.enabled || this.busy) return;
    const n = this.slots * 2;
    encoder.resolveQuerySet(this.querySet!, 0, n, this.resolveBuf!, 0);
    encoder.copyBufferToBuffer(this.resolveBuf!, 0, this.readBuf!, 0, n * 8);
    this.encoded = true;
  }

  /** Call right after queue.submit(). */
  async afterSubmit() {
    if (!this.encoded) return;
    this.busy = true;
    try {
      await this.readBuf!.mapAsync(GPUMapMode.READ);
      const t = new BigUint64Array(this.readBuf!.getMappedRange().slice(0));
      this.readBuf!.unmap();
      for (let s = 0; s < this.slots; s++) {
        const d = t[s * 2 + 1] - t[s * 2];
        if (d >= 0n) this.ms[s] = Number(d) / 1e6;
      }
    } catch {
      // the device was destroyed / lost while the timestamp read was pending: nothing to report
    } finally {
      this.busy = false;
    }
  }
}
