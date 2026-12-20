/**
 * meshopt decoding for glTF files compressed with `EXT_meshopt_compression` (what `gltfpack -c` writes): vertex attributes, triangle
 * indices and index sequences, plus the octahedral / quaternion / exponential / colour filters.
 *
 * This is a TypeScript port of the reference decoder of the meshoptimizer library (https://github.com/zeux/meshoptimizer,
 * `js/meshopt_decoder_reference.js` by Jasper St. Pierre, distributed under the MIT licence, copyright (C) 2016-2026 Arseny
 * Kapoulkine). Verified against the library's own encoder in the smoke test ("glTF meshopt"). Format versions 0 and 1.
 * @experimental
 */

export type MeshoptFilter = 'NONE' | 'OCTAHEDRAL' | 'QUATERNION' | 'EXPONENTIAL' | 'COLOR';
export type MeshoptMode = 'ATTRIBUTES' | 'TRIANGLES' | 'INDICES';

function check(cond: boolean, what: string) {
  if (!cond) throw new Error('meshopt: ' + what);
}

const dezig = (v: number) => (v >>> 1) ^ -(v & 1);

/** Decode a vertex buffer (`count` elements of `byteStride` bytes) into a new byte array. */
export function decodeVertexBuffer(count: number, byteStride: number, source: Uint8Array, filter: MeshoptFilter = 'NONE'): Uint8Array {
  check(source[0] === 0xa0 || source[0] === 0xa1, 'not a vertex buffer (bad header byte)');
  check(byteStride > 0 && byteStride % 4 === 0, 'vertex stride must be a multiple of 4');
  const target = new Uint8Array(count * byteStride);
  const version = source[0] & 0x0f;
  const maxBlockElements = Math.min((0x2000 / byteStride) & ~0x0f, 0x100);
  const deltas = new Uint8Array(maxBlockElements * byteStride);
  const tailSize = version === 0 ? byteStride : byteStride + byteStride / 4;
  const tailDataOffs = source.length - tailSize;
  const tempData = source.slice(tailDataOffs, tailDataOffs + byteStride);               // what the deltas are relative to
  const channels = version === 0 ? null : source.slice(tailDataOffs + byteStride, tailDataOffs + tailSize);
  let srcOffs = 1;
  const headerModes = [[0, 2, 4, 8], [0, 1, 2, 4], [1, 2, 4, 8]];

  for (let dstElemBase = 0; dstElemBase < count; dstElemBase += maxBlockElements) {
    const blockCount = Math.min(count - dstElemBase, maxBlockElements);
    const groupCount = ((blockCount + 0x0f) & ~0x0f) >>> 4;
    const headerByteCount = ((groupCount + 0x03) & ~0x03) >>> 2;
    const controlBitsOffs = srcOffs;
    srcOffs += version === 0 ? 0 : byteStride / 4;
    deltas.fill(0);

    for (let byte = 0; byte < byteStride; byte++) {
      const deltaBase = byte * blockCount;
      const controlMode = version === 0 ? 0 : (source[controlBitsOffs + (byte >>> 2)] >>> ((byte & 0x03) << 1)) & 0x03;
      if (controlMode === 2) continue;                                                  // all deltas are 0, nothing stored
      if (controlMode === 3) {                                                          // stored verbatim
        deltas.set(source.subarray(srcOffs, srcOffs + blockCount), deltaBase);
        srcOffs += blockCount;
        continue;
      }
      const headerBitsOffs = srcOffs;
      srcOffs += headerByteCount;
      for (let group = 0; group < groupCount; group++) {
        const mode = (source[headerBitsOffs + (group >>> 2)] >>> ((group & 0x03) << 1)) & 0x03;
        const modeBits = headerModes[version === 0 ? 0 : controlMode + 1][mode];
        const deltaOffs = deltaBase + (group << 4);
        if (modeBits === 0) continue;
        if (modeBits === 1) {                                                           // 1-bit sentinel encoding
          const srcBase = srcOffs;
          srcOffs += 2;
          for (let m = 0; m < 16; m++) {
            let delta = (source[srcBase + (m >>> 3)] >>> (m & 0x07)) & 0x01;
            if (delta === 1) delta = source[srcOffs++];
            deltas[deltaOffs + m] = delta;
          }
        } else if (modeBits === 2) {                                                    // 2-bit
          const srcBase = srcOffs;
          srcOffs += 4;
          for (let m = 0; m < 16; m++) {
            let delta = (source[srcBase + (m >>> 2)] >>> (6 - ((m & 0x03) << 1))) & 0x03;
            if (delta === 3) delta = source[srcOffs++];
            deltas[deltaOffs + m] = delta;
          }
        } else if (modeBits === 4) {                                                    // 4-bit
          const srcBase = srcOffs;
          srcOffs += 8;
          for (let m = 0; m < 16; m++) {
            let delta = (source[srcBase + (m >>> 1)] >>> (4 - ((m & 0x01) << 2))) & 0x0f;
            if (delta === 0x0f) delta = source[srcOffs++];
            deltas[deltaOffs + m] = delta;
          }
        } else {                                                                        // 16 bytes verbatim
          deltas.set(source.subarray(srcOffs, srcOffs + 16), deltaOffs);
          srcOffs += 16;
        }
      }
    }

    // apply the deltas to the previous element
    for (let elem = 0; elem < blockCount; elem++) {
      const dstElem = dstElemBase + elem;
      for (let byteGroup = 0; byteGroup < byteStride; byteGroup += 4) {
        const channelMode = version === 0 ? 0 : channels![byteGroup >>> 2] & 0x03;
        check(channelMode !== 3, 'bad channel mode');
        if (channelMode === 0) {                                                        // byte deltas
          for (let byte = byteGroup; byte < byteGroup + 4; byte++) {
            const temp = (tempData[byte] + dezig(deltas[byte * blockCount + elem])) & 0xff;
            target[dstElem * byteStride + byte] = tempData[byte] = temp;
          }
        } else if (channelMode === 1) {                                                 // 16-bit deltas
          for (let byte = byteGroup; byte < byteGroup + 4; byte += 2) {
            const delta = dezig(deltas[byte * blockCount + elem] + (deltas[(byte + 1) * blockCount + elem] << 8));
            const temp = ((tempData[byte] + (tempData[byte + 1] << 8)) + delta) & 0xffff;
            const o = dstElem * byteStride + byte;
            target[o] = tempData[byte] = temp & 0xff;
            target[o + 1] = tempData[byte + 1] = temp >>> 8;
          }
        } else {                                                                        // 32-bit rotated xor deltas
          const byte = byteGroup;
          const delta = deltas[byte * blockCount + elem] + (deltas[(byte + 1) * blockCount + elem] << 8) + (deltas[(byte + 2) * blockCount + elem] << 16) + (deltas[(byte + 3) * blockCount + elem] << 24);
          let temp = tempData[byte] + (tempData[byte + 1] << 8) + (tempData[byte + 2] << 16) + (tempData[byte + 3] << 24);
          const rot = channels![byteGroup >>> 2] >>> 4;
          temp = temp ^ ((delta >>> rot) | (delta << (32 - rot)));
          const o = dstElem * byteStride + byte;
          target[o] = tempData[byte] = temp & 0xff;
          target[o + 1] = tempData[byte + 1] = (temp >>> 8) & 0xff;
          target[o + 2] = tempData[byte + 2] = (temp >>> 16) & 0xff;
          target[o + 3] = tempData[byte + 3] = temp >>> 24;
        }
      }
    }
  }
  check(srcOffs === source.length - Math.max(tailSize, version === 0 ? 32 : 24), 'vertex buffer size mismatch (corrupt data?)');
  applyFilter(target, count, byteStride, filter);
  return target;
}

function applyFilter(target: Uint8Array, count: number, byteStride: number, filter: MeshoptFilter) {
  if (filter === 'OCTAHEDRAL') {
    check(byteStride === 4 || byteStride === 8, 'octahedral filter needs stride 4 or 8');
    const dst = byteStride === 4 ? new Int8Array(target.buffer, target.byteOffset, count * 4) : new Int16Array(target.buffer, target.byteOffset, count * 4);
    const maxInt = byteStride === 4 ? 127 : 32767;
    for (let i = 0; i < count * 4; i += 4) {
      let x = dst[i], y = dst[i + 1];
      const one = dst[i + 2];
      x /= one; y /= one;
      const z = 1 - Math.abs(x) - Math.abs(y);
      const t = Math.max(-z, 0);
      x -= x >= 0 ? t : -t;
      y -= y >= 0 ? t : -t;
      const h = maxInt / Math.sqrt(x * x + y * y + z * z);
      dst[i] = Math.round(x * h); dst[i + 1] = Math.round(y * h); dst[i + 2] = Math.round(z * h);
    }
  } else if (filter === 'QUATERNION') {
    check(byteStride === 8, 'quaternion filter needs stride 8');
    const dst = new Int16Array(target.buffer, target.byteOffset, count * 4);
    for (let i = 0; i < count * 4; i += 4) {
      const inputW = dst[i + 3];
      const maxComponent = inputW & 0x03;
      const s = Math.SQRT1_2 / (inputW | 0x03);
      const x = dst[i] * s, y = dst[i + 1] * s, z = dst[i + 2] * s;
      const w = Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z));
      dst[i + ((maxComponent + 1) % 4)] = Math.round(x * 32767);
      dst[i + ((maxComponent + 2) % 4)] = Math.round(y * 32767);
      dst[i + ((maxComponent + 3) % 4)] = Math.round(z * 32767);
      dst[i + ((maxComponent + 0) % 4)] = Math.round(w * 32767);
    }
  } else if (filter === 'EXPONENTIAL') {
    check((byteStride & 3) === 0, 'exponential filter needs a stride that is a multiple of 4');
    const n = count * (byteStride / 4);
    const bits = new Uint32Array(1), f = new Float32Array(bits.buffer);
    const src = new Int32Array(target.buffer, target.byteOffset, n), dst = new Float32Array(target.buffer, target.byteOffset, n);
    for (let i = 0; i < n; i++) {
      const v = src[i];
      bits[0] = ((v >> 24) + 127) << 23;                                                // 2 ** exponent
      dst[i] = f[0] * ((v << 8) >> 8);
    }
  } else if (filter === 'COLOR') {
    check(byteStride === 4 || byteStride === 8, 'colour filter needs stride 4 or 8');
    const maxInt = (1 << (byteStride * 2)) - 1;
    const u = byteStride === 4 ? new Uint8Array(target.buffer, target.byteOffset, count * 4) : new Uint16Array(target.buffer, target.byteOffset, count * 4);
    const s = byteStride === 4 ? new Int8Array(target.buffer, target.byteOffset, count * 4) : new Int16Array(target.buffer, target.byteOffset, count * 4);
    for (let i = 0; i < count * 4; i += 4) {
      const y = u[i], co = s[i + 1], cg = s[i + 2], alphaInput = u[i + 3];
      const as = (1 << (31 - Math.clz32(alphaInput) + 1)) - 1;
      let a = alphaInput & (as >> 1);
      a = (a << 1) | (a & 1);
      const ss = maxInt / as;
      u[i] = Math.round((y + co - cg) * ss); u[i + 1] = Math.round((y + cg) * ss); u[i + 2] = Math.round((y - co - cg) * ss); u[i + 3] = Math.round(a * ss);
    }
  }
}

/** Decode a triangle index buffer (3 indices per triangle) into 16-bit or 32-bit indices as raw bytes. */
export function decodeIndexBuffer(count: number, byteStride: number, source: Uint8Array): Uint8Array {
  check(source[0] === 0xe1, 'not an index buffer (bad header byte)');
  check(count % 3 === 0, 'triangle index count must be a multiple of 3');
  check(byteStride === 2 || byteStride === 4, 'index stride must be 2 or 4');
  const target = new Uint8Array(count * byteStride);
  const dst = byteStride === 2 ? new Uint16Array(target.buffer) : new Uint32Array(target.buffer);
  const triCount = count / 3;
  let codeOffs = 1, dataOffs = codeOffs + triCount;
  const codeauxOffs = source.length - 16;
  const readLEB128 = () => { let n = 0; for (let i = 0; ; i += 7) { const b = source[dataOffs++]; n |= (b & 0x7f) << i; if (b < 0x80) return n; } };
  let next = 0, last = 0;
  const edgeFifo = new Uint32Array(32), vertexFifo = new Uint32Array(16);
  let eo = 0, vo = 0;
  const readE = (n: number) => edgeFifo[(eo - 1 - n) & 31];
  const pushE = (v: number) => { edgeFifo[eo] = v; eo = (eo + 1) & 31; };
  const readV = (n: number) => vertexFifo[(vo - 1 - n) & 15];
  const pushV = (v: number) => { vertexFifo[vo] = v; vo = (vo + 1) & 15; };
  const decodeIndex = (v: number) => (last += dezig(v));
  let d = 0;
  for (let i = 0; i < triCount; i++) {
    const code = source[codeOffs++];
    const b0 = code >>> 4, b1 = code & 0x0f;
    if (b0 < 0x0f) {
      const a = readE(b0 << 1), b = readE((b0 << 1) + 1);
      let c: number;
      if (b1 === 0) { c = next++; pushV(c); }
      else if (b1 < 0x0d) c = readV(b1);
      else if (b1 === 0x0d) { c = --last; pushV(c); }
      else if (b1 === 0x0e) { c = ++last; pushV(c); }
      else { c = decodeIndex(readLEB128()); pushV(c); }
      pushE(b); pushE(c); pushE(c); pushE(a);                                           // fifo pushes happen backwards
      dst[d++] = a; dst[d++] = b; dst[d++] = c;
    } else {
      let a: number, b: number, c: number;
      if (b1 < 0x0e) {
        const e = source[codeauxOffs + b1], z = e >>> 4, w = e & 0x0f;
        a = next++;
        b = z === 0 ? next++ : readV(z - 1);
        c = w === 0 ? next++ : readV(w - 1);
        pushV(a);
        if (z === 0) pushV(b);
        if (w === 0) pushV(c);
      } else {
        const e = source[dataOffs++];
        if (e === 0) next = 0;
        const z = e >>> 4, w = e & 0x0f;
        a = b1 === 0x0e ? next++ : decodeIndex(readLEB128());
        b = z === 0 ? next++ : z === 0x0f ? decodeIndex(readLEB128()) : readV(z - 1);
        c = w === 0 ? next++ : w === 0x0f ? decodeIndex(readLEB128()) : readV(w - 1);
        pushV(a);
        if (z === 0 || z === 0x0f) pushV(b);
        if (w === 0 || w === 0x0f) pushV(c);
      }
      pushE(a); pushE(b); pushE(b); pushE(c); pushE(c); pushE(a);
      dst[d++] = a; dst[d++] = b; dst[d++] = c;
    }
  }
  return target;
}

/** Decode an index sequence (line / point lists, triangle strips) into 16-bit or 32-bit indices as raw bytes. */
export function decodeIndexSequence(count: number, byteStride: number, source: Uint8Array): Uint8Array {
  check(source[0] === 0xd1, 'not an index sequence (bad header byte)');
  check(byteStride === 2 || byteStride === 4, 'index stride must be 2 or 4');
  const target = new Uint8Array(count * byteStride);
  const dst = byteStride === 2 ? new Uint16Array(target.buffer) : new Uint32Array(target.buffer);
  let o = 1;
  const last = new Uint32Array(2);
  for (let i = 0; i < count; i++) {
    let v = 0;
    for (let s = 0; ; s += 7) { const b = source[o++]; v |= (b & 0x7f) << s; if (b < 0x80) break; }
    const b = v & 1;
    dst[i] = last[b] += dezig(v >>> 1);
  }
  return target;
}

/** The glTF `EXT_meshopt_compression` entry point: decode one buffer view (`count` elements of `size` bytes) in the given mode. */
export function decodeMeshoptBuffer(count: number, size: number, source: Uint8Array, mode: MeshoptMode, filter: MeshoptFilter = 'NONE'): Uint8Array {
  if (mode === 'ATTRIBUTES') return decodeVertexBuffer(count, size, source, filter);
  if (mode === 'TRIANGLES') return decodeIndexBuffer(count, size, source);
  if (mode === 'INDICES') return decodeIndexSequence(count, size, source);
  throw new Error('meshopt: unknown mode ' + mode);
}
