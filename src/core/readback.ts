/**
 * GPU -> CPU readback with guaranteed cleanup. Every staging buffer is destroyed in a finally block, so a failed
 * `mapAsync` (device lost, destroyed buffer, out of memory) never leaks GPU memory. All engine readbacks go through here.
 */
export async function readBuffers(device: GPUDevice, sources: [buffer: GPUBuffer, bytes: number, offset?: number][]): Promise<ArrayBuffer[]> {
  const stages: GPUBuffer[] = [];
  try {
    const enc = device.createCommandEncoder({ label: 'readback' });
    for (const [buf, bytes, offset = 0] of sources) {
      const size = Math.max(16, Math.ceil(bytes / 4) * 4);
      const st = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ, label: 'readbackStaging' });
      stages.push(st);
      enc.copyBufferToBuffer(buf, offset, st, 0, size);
    }
    device.queue.submit([enc.finish()]);
    await Promise.all(stages.map((s) => s.mapAsync(GPUMapMode.READ)));
    return stages.map((s) => s.getMappedRange().slice(0));
  } finally {
    for (const s of stages) s.destroy();
  }
}

/** Read one buffer (or a byte range of it) back to the CPU. Slow: not for the hot path. */
export async function readBuffer(device: GPUDevice, buffer: GPUBuffer, bytes: number, offset = 0): Promise<ArrayBuffer> {
  return (await readBuffers(device, [[buffer, bytes, offset]]))[0];
}
