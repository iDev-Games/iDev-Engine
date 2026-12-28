import type { LowPoly, PartOptions } from './lowpoly';
import type { Vec3 } from './model';
import { PolyMesh, type PolyData } from './polymesh';
import { bakeAO, bakeCurvature, shadeColors, wearColors } from './bake';

/**
 * ModelStage: the build pattern of the hard-surface models (`lowPolyCarLab`, `marksmanHigh`, `lowPolyDefender`) as a reusable tool. You `put` meshes (PolyMesh or plain vertices and faces) with their
 * material options; the stage keeps them all, builds the mirrored side for real, turns boolean cut walls (face tag 6) into their own dark parts, and in `finish` bakes ONE ambient occlusion over the whole
 * model (every part shades every other), adds edge wear on parts you flag, and writes everything into the `LowPoly` as vertex-coloured mesh parts. @experimental
 */
type Opt = Record<string, unknown>;
interface Item { name: string; joint: string; mesh: PolyData; opt: Opt; wear: boolean; ao: boolean }

export interface FinishOptions {
  /** Bake ambient occlusion (default true). */
  ao?: boolean;
  /** Rays per vertex (default 20), how far an occluder counts (cells, default 0.12), the ray offset (cells, default 0.002). */
  rays?: number; distance?: number; bias?: number;
  /** How dark the deepest crease gets per part (0..1). Default: 0.5; names starting `light.` or `glass.` get 0.12 (a lens sits inside its own bezel), name `body` 0.8. */
  strength?: (name: string) => number;
  /** Edge wear on parts flagged with `wear` (default on): the colour of a worn edge, how much, the curvature that counts as full wear, how dark the cavities get. */
  wear?: boolean; edgeColor?: number; wearAmount?: number; wearScale?: number; dirt?: number;
}

export class ModelStage {
  readonly items: Item[] = [];
  /** @param darkColor the colour of boolean cut walls */
  constructor(readonly m: LowPoly, readonly darkColor = 0x0b0c0d) {}

  private mirrored(d: PolyData): PolyData { return { verts: d.verts.map((v) => [-v[0], v[1], v[2]] as Vec3), faces: d.faces.map((f) => [...f]).map((f) => f.reverse()) }; }

  /**
   * Stage a mesh. Faces tagged 6 become `dark.<name>Cut`. `mirror` also stages the left-right copy (on `mirrorJoint` if given, e.g. the other wheel joint). `wear` (default false) lightens
   * its convex edges at the end. `ao` (default true) takes part in the occlusion bake as a RECEIVER (it always occludes the others).
   */
  put(name: string, joint: string, mesh: PolyMesh | PolyData, opt: Opt, flags: { mirror?: boolean; mirrorJoint?: string; wear?: boolean; ao?: boolean } = {}): void {
    const parts: [string, PolyData, Opt, boolean][] = [];
    const wear = flags.wear ?? false;
    if (mesh instanceof PolyMesh) {
      const main = mesh.part(0);
      if (main.faces.length) parts.push([name, main, opt, wear]);
      // any other tag is a part of its own only when asked for through `tagParts`; tag 6 is the cut wall
      const cut = mesh.part(6);
      if (cut.faces.length) parts.push(['dark.' + name.replace(/^[a-z]+\./, '') + 'Cut', cut, { color: this.darkColor, rough: 0.9, smooth: false }, false]);
    } else parts.push([name, mesh, opt, wear]);
    for (const [n, d, op, wr] of parts) {
      this.items.push({ name: n, joint, mesh: d, opt: op, wear: wr, ao: flags.ao !== false });
      if (flags.mirror) this.items.push({ name: n, joint: flags.mirrorJoint ?? joint, mesh: this.mirrored(d), opt: op, wear: wr, ao: flags.ao !== false });
    }
  }

  /** Stage one tag of a PolyMesh as its own part (windows, trim): the same as `put` with `mesh.part(tag)`. */
  putTag(name: string, joint: string, mesh: PolyMesh, tag: number, opt: Opt, flags: { mirror?: boolean; mirrorJoint?: string; wear?: boolean; ao?: boolean } = {}): void {
    const d = mesh.part(tag);
    if (d.faces.length) this.put(name, joint, d, opt, flags);
  }

  /** Bake and write everything into the `LowPoly` (parts become `m.mesh` calls with vertex colours). */
  finish(o: FinishOptions = {}): void {
    const ao = o.ao === false ? null : bakeAO(this.items.map((q) => ({ verts: q.mesh.verts, faces: q.mesh.faces })), { rays: o.rays ?? 20, distance: o.distance ?? 0.12, bias: o.bias ?? 0.002 });
    const strength = o.strength ?? ((n: string) => (n === 'body' ? 0.8 : /^(light|lamp|taillamp|glass)\./.test(n) ? 0.12 : 0.5));
    this.items.forEach((q, i) => {
      const base = typeof q.opt.color === 'number' ? (q.opt.color as number) : undefined;
      let colours: number[] | undefined;
      if (base !== undefined && q.opt.pattern !== 'glass') {
        const worn = o.wear !== false && q.wear ? wearColors(base, bakeCurvature(q.mesh), { edgeColor: o.edgeColor ?? 0x8d9096, amount: o.wearAmount ?? 0.5, dirt: o.dirt ?? 0.25, scale: o.wearScale ?? 25 }) : null;
        if (ao && q.ao) colours = shadeColors(worn ?? base, ao[i], strength(q.name));
        else if (worn) colours = worn;
      }
      this.m.mesh(q.name, q.joint, q.mesh.verts, q.mesh.faces, q.opt as unknown as PartOptions, colours);
    });
  }
}
