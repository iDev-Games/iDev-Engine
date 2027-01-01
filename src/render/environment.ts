/**
 * Image-based lighting: an environment (sky, room, studio) that lights every surface and shows up in reflections.
 *
 * Build one from an equirectangular image (HDR `.hdr` file, any browser image, raw floats) or from a procedural gradient (no files),
 * then `engine.renderer.environment = env`. The engine pre-filters it ON THE CPU once (a few hundred ms at the default size):
 *  - diffuse light = 9 spherical-harmonic coefficients (cosine-convolved), evaluated in the shader;
 *  - specular = a cube map whose mip level `m` holds the GGX-blurred environment for roughness `m / (mips - 1)`.
 * All lit shaders (terrain, voxels, crowds, soft meshes, your own meshes) read it through the shadow bind group (group 1, bindings 3-4)
 * and the shadow uniform (`env` and `sh`). @experimental
 */

/** Float32 RGBA equirectangular image: x = longitude (0..1 around, 0.5 = +X), y = latitude (0 = up, 1 = down). */
export interface EquirectImage { width: number; height: number; data: Float32Array }

export interface GradientOptions {
  /** Linear RGB colours (can exceed 1 for HDR). */
  zenith?: [number, number, number];
  horizon?: [number, number, number];
  ground?: [number, number, number];
  /** Direction TO the sun; add `sunColor` (HDR, e.g. [40, 34, 24]) to paint a sun disc into the environment. */
  sunDirection?: [number, number, number];
  sunColor?: [number, number, number];
  /** Angular radius of the sun disc in radians (default 0.05). */
  sunSize?: number;
}

export interface EnvironmentOptions {
  /** Cube face size in texels (power of two, default 64, about 0.2 s of CPU; 128 takes about 0.8 s and 256 about 3 s, measured). Larger = sharper mirror reflections. */
  size?: number;
  /** Multiplies all light from the environment (default 1). */
  intensity?: number;
}

const PI = Math.PI;

function toHalf(v: number): number {
  const f = new Float32Array(1), u = new Uint32Array(f.buffer);
  f[0] = v;
  const x = u[0];
  const sign = (x >>> 16) & 0x8000;
  let e = ((x >>> 23) & 0xff) - 127 + 15;
  let m = x & 0x7fffff;
  if (e <= 0) { if (e < -10) return sign; m = (m | 0x800000) >> (1 - e); return sign | (m >> 13); }
  if (e >= 31) return sign | 0x7c00;           // overflow: clamp to infinity (HDR values this large are clamped by the caller)
  return sign | (e << 10) | (m >> 13);
}

/** Parse a Radiance `.hdr` (RGBE, new-style RLE or flat) file into linear float RGBA. */
export function parseHDR(input: ArrayBuffer | Uint8Array): EquirectImage {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  let p = 0;
  const line = () => { let s = ''; while (p < b.length && b[p] !== 10) s += String.fromCharCode(b[p++]); p++; return s; };
  const magic = line();
  if (!magic.startsWith('#?')) throw new Error('parseHDR: not a Radiance .hdr file (missing "#?" header).');
  let l = line();
  while (l.length > 0) l = line();               // header lines until the blank line
  const res = line().split(/\s+/);                // "-Y 512 +X 1024"
  const height = parseInt(res[1], 10), width = parseInt(res[3], 10);
  if (!(width > 0 && height > 0) || res[0] !== '-Y' || res[2] !== '+X') throw new Error('parseHDR: only "-Y h +X w" images are supported, got "' + res.join(' ') + '".');
  const data = new Float32Array(width * height * 4);
  const scan = new Uint8Array(width * 4);
  for (let y = 0; y < height; y++) {
    const a = b[p], bb = b[p + 1], c = b[p + 2], d = b[p + 3];
    if (width >= 8 && width < 32768 && a === 2 && bb === 2 && (c & 0x80) === 0) {
      if (((c << 8) | d) !== width) throw new Error('parseHDR: scanline width mismatch.');
      p += 4;
      for (let ch = 0; ch < 4; ch++) {
        let x = 0;
        while (x < width) {
          let n = b[p++];
          if (n > 128) { n -= 128; const v = b[p++]; for (let k = 0; k < n; k++) scan[(x++) * 4 + ch] = v; }
          else { for (let k = 0; k < n; k++) scan[(x++) * 4 + ch] = b[p++]; }
        }
      }
    } else {
      for (let x = 0; x < width; x++) { scan.set(b.subarray(p, p + 4), x * 4); p += 4; }   // flat (uncompressed) scanline
    }
    for (let x = 0; x < width; x++) {
      const e = scan[x * 4 + 3], o = (y * width + x) * 4;
      const s = e === 0 ? 0 : Math.pow(2, e - 136);
      data[o] = scan[x * 4] * s; data[o + 1] = scan[x * 4 + 1] * s; data[o + 2] = scan[x * 4 + 2] * s; data[o + 3] = 1;
    }
  }
  return { width, height, data };
}

/** Build a procedural sky-like equirect image: zenith / horizon / ground gradient plus an optional sun disc. */
export function gradientEquirect(o: GradientOptions = {}, width = 256, height = 128): EquirectImage {
  const zen = o.zenith ?? [0.10, 0.25, 0.65], hor = o.horizon ?? [0.62, 0.72, 0.88], gnd = o.ground ?? [0.20, 0.19, 0.17];
  const sd = o.sunDirection ? (() => { const d = o.sunDirection!, l = Math.hypot(...d) || 1; return [d[0] / l, d[1] / l, d[2] / l]; })() : null;
  const sc = o.sunColor ?? [0, 0, 0], size = Math.cos(o.sunSize ?? 0.05);
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const th = ((y + 0.5) / height) * PI, dy = Math.cos(th), sn = Math.sin(th);
    for (let x = 0; x < width; x++) {
      const ph = ((x + 0.5) / width - 0.5) * 2 * PI, dx = sn * Math.cos(ph), dz = sn * Math.sin(ph);
      const up = Math.pow(Math.min(Math.max(dy, 0), 1), 0.42), below = 1 - Math.min(Math.max((dy + 0.10) / 0.10, 0), 1);
      const o4 = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) {
        let v = hor[c] + (zen[c] - hor[c]) * up;
        v = v + (gnd[c] - v) * below;
        if (sd && dx * sd[0] + dy * sd[1] + dz * sd[2] > size) v += sc[c];
        data[o4 + c] = v;
      }
      data[o4 + 3] = 1;
    }
  }
  return { width, height, data };
}

/** CPU pre-filtering result: spherical-harmonic diffuse + cube mips (RGBA float per face and mip). */
interface Filtered { size: number; mips: number; faces: Float32Array[][]; sh: Float32Array; sun: { direction: [number, number, number]; strength: number } }

const HALF_MAX = 60000;

function pyramid(img: EquirectImage): EquirectImage[] {
  const levels = [img];
  let cur = img;
  while (cur.width > 16 && cur.height > 8) {
    const w = cur.width >> 1, h = cur.height >> 1, d = new Float32Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) {
      const i = ((2 * y) * cur.width + 2 * x) * 4 + c, r = cur.width * 4;
      d[(y * w + x) * 4 + c] = (cur.data[i] + cur.data[i + 4] + cur.data[i + r] + cur.data[i + r + 4]) * 0.25;
    }
    cur = { width: w, height: h, data: d };
    levels.push(cur);
  }
  return levels;
}

function texelAt(img: EquirectImage, x: number, y: number, out: number[]) {
  x = ((x % img.width) + img.width) % img.width;
  y = Math.min(Math.max(y, 0), img.height - 1);
  const i = (y * img.width + x) * 4;
  out[0] = img.data[i]; out[1] = img.data[i + 1]; out[2] = img.data[i + 2];
}

const T0 = [0, 0, 0], T1 = [0, 0, 0], T2 = [0, 0, 0], T3 = [0, 0, 0];
function bilinear(img: EquirectImage, dx: number, dy: number, dz: number, out: number[]) {
  const u = (Math.atan2(dz, dx) / (2 * PI) + 0.5) * img.width - 0.5;
  const v = (Math.acos(Math.min(Math.max(dy, -1), 1)) / PI) * img.height - 0.5;
  const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0;
  texelAt(img, x0, y0, T0); texelAt(img, x0 + 1, y0, T1); texelAt(img, x0, y0 + 1, T2); texelAt(img, x0 + 1, y0 + 1, T3);
  for (let c = 0; c < 3; c++) out[c] = (T0[c] * (1 - fx) + T1[c] * fx) * (1 - fy) + (T2[c] * (1 - fx) + T3[c] * fx) * fy;
}

const A = [0, 0, 0], B = [0, 0, 0];
function sampleLod(levels: EquirectImage[], dx: number, dy: number, dz: number, lod: number, out: number[]) {
  const l = Math.min(Math.max(lod, 0), levels.length - 1), l0 = Math.floor(l), l1 = Math.min(l0 + 1, levels.length - 1), f = l - l0;
  bilinear(levels[l0], dx, dy, dz, A);
  if (f < 1e-3 || l0 === l1) { out[0] = A[0]; out[1] = A[1]; out[2] = A[2]; return; }
  bilinear(levels[l1], dx, dy, dz, B);
  for (let c = 0; c < 3; c++) out[c] = A[c] * (1 - f) + B[c] * f;
}

/** Direction of cube face texel (OpenGL cube-map convention, which WebGPU uses). */
function faceDir(face: number, u: number, v: number): [number, number, number] {
  let d: [number, number, number];
  switch (face) {
    case 0: d = [1, -v, -u]; break;
    case 1: d = [-1, -v, u]; break;
    case 2: d = [u, 1, v]; break;
    case 3: d = [u, -1, -v]; break;
    case 4: d = [u, -v, 1]; break;
    default: d = [-u, -v, -1]; break;
  }
  const l = Math.hypot(d[0], d[1], d[2]);
  return [d[0] / l, d[1] / l, d[2] / l];
}

function radicalInverse(i: number): number {
  let bits = i; bits = ((bits << 16) | (bits >>> 16)) >>> 0;
  bits = (((bits & 0x55555555) << 1) | ((bits & 0xaaaaaaaa) >>> 1)) >>> 0;
  bits = (((bits & 0x33333333) << 2) | ((bits & 0xcccccccc) >>> 2)) >>> 0;
  bits = (((bits & 0x0f0f0f0f) << 4) | ((bits & 0xf0f0f0f0) >>> 4)) >>> 0;
  bits = (((bits & 0x00ff00ff) << 8) | ((bits & 0xff00ff00) >>> 8)) >>> 0;
  return bits * 2.3283064365386963e-10;
}

/** Pre-filter an equirect image (exported for tests and tooling). */
export function filterEnvironment(src: EquirectImage, size = 128): Filtered {
  const levels = pyramid({ width: src.width, height: src.height, data: src.data });
  const mips = Math.floor(Math.log2(size)) + 1;
  const faces: Float32Array[][] = [];
  const texelSA = (2 * PI * PI) / (src.width * src.height);          // solid angle of one source texel at the equator
  const out = [0, 0, 0];
  for (let m = 0; m < mips; m++) {
    const SAMPLES = m <= 2 ? 24 : 64;                          // narrow lobes need few samples; the wide ones are tiny images
    const s = size >> m, rough = m / (mips - 1), alpha = rough * rough, perFace: Float32Array[] = [];
    for (let f = 0; f < 6; f++) {
      const d = new Float32Array(s * s * 4);
      for (let j = 0; j < s; j++) for (let i = 0; i < s; i++) {
        const N = faceDir(f, ((i + 0.5) / s) * 2 - 1, ((j + 0.5) / s) * 2 - 1);
        const o = (j * s + i) * 4;
        if (m === 0) {
          sampleLod(levels, N[0], N[1], N[2], Math.max(0, Math.log2(src.width / (4 * s))), out);
          d[o] = out[0]; d[o + 1] = out[1]; d[o + 2] = out[2];
        } else {
          // tangent frame around N
          const up = Math.abs(N[1]) < 0.999 ? [0, 1, 0] : [1, 0, 0];
          let tx = up[1] * N[2] - up[2] * N[1], ty = up[2] * N[0] - up[0] * N[2], tz = up[0] * N[1] - up[1] * N[0];
          const tl = Math.hypot(tx, ty, tz); tx /= tl; ty /= tl; tz /= tl;
          const bx = N[1] * tz - N[2] * ty, by = N[2] * tx - N[0] * tz, bz = N[0] * ty - N[1] * tx;
          let r = 0, g = 0, bl = 0, wsum = 0;
          for (let k = 0; k < SAMPLES; k++) {
            const u1 = (k + 0.5) / SAMPLES, u2 = radicalInverse(k);
            const cosT = Math.sqrt((1 - u2) / (1 + (alpha * alpha - 1) * u2)), sinT = Math.sqrt(1 - cosT * cosT), phi = 2 * PI * u1;
            const hx = sinT * Math.cos(phi), hy = sinT * Math.sin(phi);
            const Hx = tx * hx + bx * hy + N[0] * cosT, Hy = ty * hx + by * hy + N[1] * cosT, Hz = tz * hx + bz * hy + N[2] * cosT;
            const vh = N[0] * Hx + N[1] * Hy + N[2] * Hz;             // V = N, so V.H = N.H
            const Lx = 2 * vh * Hx - N[0], Ly = 2 * vh * Hy - N[1], Lz = 2 * vh * Hz - N[2];
            const nl = N[0] * Lx + N[1] * Ly + N[2] * Lz;
            if (nl <= 0) continue;
            const a2 = alpha * alpha, dd = cosT * cosT * (a2 - 1) + 1, D = a2 / (PI * dd * dd);
            const pdf = D / 4 + 1e-6;                                  // D * NdotH / (4 VdotH) with V = N
            const sa = 1 / (SAMPLES * pdf);
            const lod = Math.max(0, 0.5 * Math.log2(sa / texelSA) + 1);
            sampleLod(levels, Lx, Ly, Lz, lod, out);
            r += out[0] * nl; g += out[1] * nl; bl += out[2] * nl; wsum += nl;
          }
          const inv = wsum > 0 ? 1 / wsum : 0;
          d[o] = r * inv; d[o + 1] = g * inv; d[o + 2] = bl * inv;
        }
        d[o + 3] = 1;
      }
      perFace.push(d);
    }
    faces.push(perFace);
  }
  return { size, mips, faces, sh: shCoefficients(src), sun: brightestDirection(src) };
}

/**
 * Where the main light in the image is: the luminance-weighted direction of the brightest texels (those within 70% of the maximum).
 * `strength` is the peak luminance, so a sunless sky reports a small value (about 1) and a sun a large one.
 */
export function brightestDirection(img: EquirectImage): { direction: [number, number, number]; strength: number } {
  const { width: w, height: h, data } = img;
  let max = 0;
  for (let i = 0; i < w * h; i++) max = Math.max(max, 0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]);
  let sx = 0, sy = 0, sz = 0;
  for (let y = 0; y < h; y++) {
    const th = ((y + 0.5) / h) * PI, dy = Math.cos(th), sn = Math.sin(th);
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      if (l < max * 0.7) continue;
      const ph = ((x + 0.5) / w - 0.5) * 2 * PI, wgt = l * sn;
      sx += sn * Math.cos(ph) * wgt; sy += dy * wgt; sz += sn * Math.sin(ph) * wgt;
    }
  }
  const len = Math.hypot(sx, sy, sz) || 1;
  return { direction: [sx / len, sy / len, sz / len], strength: max };
}

/**
 * 9 spherical-harmonic coefficients of the cosine-convolved radiance divided by PI (so `albedo * irradiance` is the diffuse ambient
 * with the same scale as the old hemisphere term), with the basis constants baked in. Layout: 9 vec4 (rgb + padding).
 * Shader: c0 + c1*y + c2*z + c3*x + c4*xy + c5*yz + c6*(3z^2-1) + c7*xz + c8*(x^2-y^2).
 */
export function shCoefficients(img: EquirectImage): Float32Array {
  const L = new Float64Array(27);
  const { width: w, height: h, data } = img;
  for (let y = 0; y < h; y++) {
    const th = ((y + 0.5) / h) * PI, dy = Math.cos(th), sn = Math.sin(th), dOmega = ((2 * PI) / w) * (PI / h) * sn;
    for (let x = 0; x < w; x++) {
      const ph = ((x + 0.5) / w - 0.5) * 2 * PI, dx = sn * Math.cos(ph), dz = sn * Math.sin(ph);
      const basis = [1, dy, dz, dx, dx * dy, dy * dz, 3 * dz * dz - 1, dx * dz, dx * dx - dy * dy];
      const i = (y * w + x) * 4;
      const col = [Math.min(data[i], HALF_MAX), Math.min(data[i + 1], HALF_MAX), Math.min(data[i + 2], HALF_MAX)];
      for (let k = 0; k < 9; k++) for (let c = 0; c < 3; c++) L[k * 3 + c] += col[c] * basis[k] * dOmega;
    }
  }
  const Yc = [0.282095, 0.488603, 0.488603, 0.488603, 1.092548, 1.092548, 0.315392, 1.092548, 0.546274];
  const band = [1, 2 / 3, 2 / 3, 2 / 3, 1 / 4, 1 / 4, 1 / 4, 1 / 4, 1 / 4];       // cosine-lobe convolution (A_l / PI)
  const out = new Float32Array(36);
  for (let k = 0; k < 9; k++) {
    // SH projection uses the real basis Y_k = Yc_k * poly_k; reconstruction multiplies by the same constant again
    for (let c = 0; c < 3; c++) out[k * 4 + c] = L[k * 3 + c] * Yc[k] * Yc[k] * band[k];
  }
  return out;
}

/** A pre-filtered environment ready for `engine.renderer.environment`. */
export class Environment {
  /**
   * THE ROOM the environment was taken in: a box in world cells. With it, reflections line up with walls at that distance instead of infinitely far away (a lamp reflects where the lamp
   * is, as seen from each surface). `centre` is where the picture was taken from (default the middle of the box). Surfaces outside the box are unaffected. Null (default): a sky.
   */
  box: { min: [number, number, number]; max: [number, number, number]; centre?: [number, number, number] } | null = null;
  readonly texture: GPUTexture;
  readonly view: GPUTextureView;
  readonly mips: number;
  /** 9 x vec4 of diffuse spherical-harmonic coefficients (see `shCoefficients`). */
  readonly sh: Float32Array;
  /** Multiplier on all light from the environment. */
  intensity: number;
  /** Rotate the environment about the vertical axis, in radians (positive turns the sky counter-clockwise seen from above). */
  rotation = 0;
  /** Direction TO the brightest light in the image (the sun, if there is one) in the environment's own frame; rotate with `sunDirection()`. */
  readonly sunDirectionLocal: [number, number, number];
  /** Peak luminance of the image: about 1 for an overcast or gradient sky, tens or hundreds when it contains a sun. */
  readonly sunStrength: number;
  /** World-space direction to the brightest light, including `rotation`: assign it to `engine.renderer.sun.direction` to line the sun's light and shadows up with the environment. */
  sunDirection(): [number, number, number] {
    const c = Math.cos(this.rotation), s = Math.sin(this.rotation), d = this.sunDirectionLocal;
    return [c * d[0] + s * d[2], d[1], -s * d[0] + c * d[2]];
  }
  /** Draw the environment as the sky behind everything (default true). Set false to keep the built-in sky as the background. */
  showBackground = true;

  private constructor(readonly device: GPUDevice, f: Filtered, intensity: number) {
    this.mips = f.mips;
    this.sh = f.sh;
    this.sunDirectionLocal = f.sun.direction;
    this.sunStrength = f.sun.strength;
    this.intensity = intensity;
    this.texture = device.createTexture({
      label: 'environment', size: [f.size, f.size, 6], format: 'rgba16float', mipLevelCount: f.mips,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    for (let m = 0; m < f.mips; m++) {
      const s = f.size >> m;
      for (let face = 0; face < 6; face++) {
        const src = f.faces[m][face], half = new Uint16Array(s * s * 4);
        for (let i = 0; i < half.length; i++) half[i] = toHalf(Math.min(src[i], HALF_MAX));
        device.queue.writeTexture({ texture: this.texture, mipLevel: m, origin: [0, 0, face] }, half, { bytesPerRow: s * 8, rowsPerImage: s }, [s, s, 1]);
      }
    }
    this.view = this.texture.createView({ dimension: 'cube' });
  }

  /** From linear float RGBA equirectangular pixels. */
  static fromEquirect(device: GPUDevice, image: EquirectImage, opts: EnvironmentOptions = {}): Environment {
    const size = Math.min(Math.max(opts.size ?? 64, 16), 512);
    return new Environment(device, filterEnvironment(image, 2 ** Math.round(Math.log2(size))), opts.intensity ?? 1);
  }

  /** From a Radiance `.hdr` file (bytes). */
  static fromHDR(device: GPUDevice, bytes: ArrayBuffer | Uint8Array, opts: EnvironmentOptions = {}): Environment {
    return Environment.fromEquirect(device, parseHDR(bytes), opts);
  }

  /** From any browser image (URL, Blob, ImageBitmap) treated as sRGB, 2:1 equirectangular. LDR: no light brighter than white. */
  static async fromImage(device: GPUDevice, source: string | Blob | ImageBitmap, opts: EnvironmentOptions = {}): Promise<Environment> {
    let bmp: ImageBitmap;
    if (typeof source === 'string') bmp = await createImageBitmap(await (await fetch(source)).blob(), { colorSpaceConversion: 'none' });
    else if (source instanceof Blob) bmp = await createImageBitmap(source, { colorSpaceConversion: 'none' });
    else bmp = source;
    const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext('2d')!;
    g.drawImage(bmp, 0, 0);
    const px = g.getImageData(0, 0, bmp.width, bmp.height).data, data = new Float32Array(bmp.width * bmp.height * 4);
    const lin = (v: number) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
    for (let i = 0; i < bmp.width * bmp.height; i++) { data[i * 4] = lin(px[i * 4]); data[i * 4 + 1] = lin(px[i * 4 + 1]); data[i * 4 + 2] = lin(px[i * 4 + 2]); data[i * 4 + 3] = 1; }
    return Environment.fromEquirect(device, { width: bmp.width, height: bmp.height, data }, opts);
  }

  /** A procedural gradient sky (no files): zenith / horizon / ground colours and an optional sun disc. */
  static gradient(device: GPUDevice, g: GradientOptions = {}, opts: EnvironmentOptions = {}): Environment {
    return Environment.fromEquirect(device, gradientEquirect(g), opts);
  }

  destroy() { this.texture.destroy(); }
}
