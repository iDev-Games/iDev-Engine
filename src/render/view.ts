/**
 * A SECOND CAMERA drawn into a texture: a mirror, a security screen, a rear-view display. Made with `engine.renderer.addView(...)`.
 * The picture has the sky, ground, terrain, meshes (skinned and instanced too) and far-tree impostors, lit and shadowed like the main
 * view; it has no fog, ambient occlusion or post effects of its own, and no crowds, particle blocks, water or soft meshes.
 * It is linear HDR, so put it on a material as its EMISSIVE map (`view.material()` does) and it is tone mapped once, with the rest.
 * Browser only.
 */
import { lookAt, mul, perspective } from '../core/math';
import { Material, Texture } from './material';
import type { Mesh, Object3D } from './sceneMesh';

type V3 = [number, number, number];

export interface RenderViewOptions {
  /** Texture size in pixels (default 256 x 128). */
  width?: number;
  height?: number;
  /** Flip left and right, as a mirror does (default false). */
  mirror?: boolean;
  /** Draw it every Nth frame (default 1): 2 halves its cost. */
  every?: number;
  /** Vertical field of view in radians (default 0.8). */
  fov?: number;
  /** How far this view draws, in cells (default 4000). */
  far?: number;
  eye?: V3;
  target?: V3;
}

export class RenderView {
  eye: V3;
  target: V3;
  up: V3 = [0, 1, 0];
  fov: number;
  near = 0.3;
  far: number;
  mirror: boolean;
  every: number;
  enabled = true;
  /** Meshes or groups left out of this view (the mirror's own glass is left out without being listed). */
  hide: Object3D[] = [];
  readonly texture: Texture;
  /** @internal */ readonly colorView: GPUTextureView;
  /** @internal */ readonly depthView: GPUTextureView;
  /** @internal */ readonly zView: GPUTextureView;
  /** @internal */ readonly camBuf: GPUBuffer;
  /** @internal */ sceneGroup: GPUBindGroup | null = null;
  /** @internal */ frame = 0;
  private owned: GPUTexture[];
  private plane: { eye: V3; centre: V3; normal: V3; width: number; height: number } | null = null;

  constructor(device: GPUDevice, readonly width: number, readonly height: number, o: RenderViewOptions, private onDispose: (v: RenderView) => void) {
    this.mirror = o.mirror ?? false;
    this.every = o.every ?? 1;
    this.fov = o.fov ?? 0.8;
    this.far = o.far ?? 4000;
    this.eye = o.eye ?? [0, 3, 0];
    this.target = o.target ?? [0, 3, 10];
    const mk = (format: GPUTextureFormat, usage: number, label: string) => device.createTexture({ size: [width, height], format, usage, label });
    const RT = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    const color = mk('rgba16float', RT | GPUTextureUsage.COPY_SRC, 'view');
    const depth = mk('r32float', GPUTextureUsage.RENDER_ATTACHMENT, 'viewDepth');
    const z = mk('depth32float', GPUTextureUsage.RENDER_ATTACHMENT, 'viewZ');
    this.owned = [color, depth, z];
    this.texture = Texture.wrap(color);
    this.colorView = color.createView();
    this.depthView = depth.createView();
    this.zView = z.createView();
    this.camBuf = device.createBuffer({ size: 416, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'viewCam' });
  }

  /**
   * A TRUE FLAT MIRROR: call every frame with the viewer's position (usually the main camera's eye) and the glass: its centre, the direction its
   * face points (`normal`, towards the viewer) and its size in cells. The picture is then exactly what that glass reflects, from that viewer, and nothing
   * behind the mirror gets in. It replaces `eye` / `target` / `fov` until you call `look()`. The glass's up is world up (for a floor mirror it is +Z).
   * Map it with `view.material()` on a surface whose u runs to the viewer's right and v downwards.
   */
  reflect(viewer: V3, centre: V3, normal: V3, width: number, height: number): void {
    this.plane = { eye: viewer, centre, normal, width, height };
  }
  /** Back to an ordinary camera (`eye`, `target`, `fov`). */
  look(): void { this.plane = null; }

  /** A material that shows this view's picture as it is (for a mirror's glass or a screen). The picture's left is u = 0, its top v = 0. */
  material(): Material {
    return new Material({ color: 0x000000, emissive: 0xffffff, emissiveMap: this.texture, roughness: 1 });
  }

  /** @internal Is this mesh left out of the view? (Its own surface must be: a texture cannot be read while it is drawn.) */
  hides(m: Mesh): boolean {
    const mt = m.material;
    if (mt.emissiveMap === this.texture || mt.map === this.texture) return true;
    for (let o: Object3D | null = m; o; o = o.parent) if (this.hide.includes(o)) return true;
    return false;
  }

  /** @internal The camera of this view: eye, view-projection and the basis the sky's rays are made from. */
  matrices(): { eye: V3; viewProj: Float32Array; right: V3; up: V3; forward: V3; tanHalf: number; aspect: number } {
    if (this.plane) {
      const g = this.plane, l = Math.hypot(...g.normal) || 1, n: V3 = [g.normal[0] / l, g.normal[1] / l, g.normal[2] / l];
      const ref: V3 = Math.abs(n[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0], k = ref[0] * n[0] + ref[1] * n[1] + ref[2] * n[2];
      let u: V3 = [ref[0] - n[0] * k, ref[1] - n[1] * k, ref[2] - n[2] * k];
      const ul = Math.hypot(...u);
      u = [u[0] / ul, u[1] / ul, u[2] / ul];
      const r: V3 = [u[1] * n[2] - u[2] * n[1], u[2] * n[0] - u[0] * n[2], u[0] * n[1] - u[1] * n[0]];          // the viewer's right
      const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const toViewer = Math.max(0.05, dot([g.eye[0] - g.centre[0], g.eye[1] - g.centre[1], g.eye[2] - g.centre[2]], n));
      // the viewer's image behind the glass
      const e: V3 = [g.eye[0] - 2 * toViewer * n[0], g.eye[1] - 2 * toViewer * n[1], g.eye[2] - 2 * toViewer * n[2]];
      const c: V3 = [g.centre[0] - e[0], g.centre[1] - e[1], g.centre[2] - e[2]];
      const d = dot(c, n), cx = dot(c, r), cy = dot(c, u), far = this.far, near = d + 0.02, kz = far / (far - near);
      const rows: [V3, number][] = [
        [[0, 1, 2].map((i) => (2 * d / g.width) * r[i] - (2 * cx / g.width) * n[i]) as V3, 0],
        [[0, 1, 2].map((i) => (2 * d / g.height) * u[i] - (2 * cy / g.height) * n[i]) as V3, 0],
        [[kz * n[0], kz * n[1], kz * n[2]], -kz * near],
        [n, 0],
      ];
      const viewProj = new Float32Array(16);
      rows.forEach(([a, w], row) => { viewProj[row] = a[0]; viewProj[4 + row] = a[1]; viewProj[8 + row] = a[2]; viewProj[12 + row] = w - dot(a, e); });
      const forward: V3 = [0, 1, 2].map((i) => n[i] + r[i] * (cx / d) + u[i] * (cy / d)) as V3;                  // the middle of an off-centre view
      return { eye: e, viewProj, right: r, up: u, forward, tanHalf: g.height / (2 * d), aspect: g.width / g.height };
    }
    const eye = this.eye, aspect = this.width / this.height;
    const { view, right, up, forward } = lookAt(eye, this.target, this.up);
    const viewProj = mul(perspective(this.fov, aspect, this.near, this.far), view);
    if (this.mirror) { for (let c = 0; c < 4; c++) viewProj[c * 4] = -viewProj[c * 4]; return { eye, viewProj, right: [-right[0], -right[1], -right[2]], up, forward, tanHalf: Math.tan(this.fov / 2), aspect }; }
    return { eye, viewProj, right, up, forward, tanHalf: Math.tan(this.fov / 2), aspect };
  }

  dispose(): void {
    this.onDispose(this);
    for (const t of this.owned) t.destroy();
    this.camBuf.destroy();
    this.owned = [];
  }
}
