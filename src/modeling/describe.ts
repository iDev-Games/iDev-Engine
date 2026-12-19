import { buildModel, type JointDef, type Part } from './model';
import type { ClipDef, Chan } from '../animation/clips';
import { UNITS } from './registry';

/**
 * Generates the model catalogue (docs/MODELS.md) from the actual model and clip definitions, so the documentation
 * can never drift from the code. Run `npm run ai -- docs` after changing any model or clip.
 */
const f = (n: number) => (Math.round(n * 1000) / 1000).toString();
const hex = (c: number) => '#' + c.toString(16).padStart(6, '0');
const vec = (v?: [number, number, number]) => (v ? `[${v.map(f).join(', ')}]` : '-');

function jointTree(joints: JointDef[]): string {
  const depth = new Map<string, number>();
  return joints
    .map((j) => {
      const d = j.parent ? (depth.get(j.parent) ?? 0) + 1 : 0;
      depth.set(j.name, d);
      return `${'  '.repeat(d)}- ${j.name}  offset ${vec(j.offset)}`;
    })
    .join('\n');
}

function chanText(label: string, c?: Chan): string | undefined {
  if (!c) return undefined;
  const [base, amp = 0, phase = 0] = c;
  if (!amp) return `${label} ${f(base)}`;
  return `${label} ${f(base)}${amp ? ` +-${f(amp)}` : ''}${phase ? ` @${f(phase)}` : ''}`;
}

function clipRows(clip: ClipDef): string {
  const rows = Object.entries(clip.joints).map(([jn, a]) => {
    const ch = [
      chanText('rx', a.rx), chanText('ry', a.ry), chanText('rz', a.rz),
      chanText('tx', a.tx), chanText('ty', a.ty), chanText('tz', a.tz),
    ].filter(Boolean);
    return `| ${jn} | ${ch.join(', ') || '-'}${a.harm && a.harm !== 1 ? `, harmonic x${a.harm}` : ''} |`;
  });
  return rows.length ? rows.join('\n') : '| (none) | |';
}

function partRows(parts: Part[]): string {
  return parts
    .map((p) => {
      const flags = [p.team ? 'team-colour' : '', p.mirrorTo ? `mirrored to ${p.mirrorTo}` : ''].filter(Boolean).join(', ');
      return `| ${p.name} | ${p.shape} | ${vec(p.size)} | ${p.joint} | ${hex(p.color)} | ${flags || '-'} |`;
    })
    .join('\n');
}

export function describeModels(): string {
  const out: string[] = [];
  out.push('# Model catalogue');
  out.push('');
  out.push('> GENERATED FILE - do not edit by hand. Regenerate with `npm run ai -- docs` after changing any model or clip.');
  out.push('> Source of truth: `src/modeling/registry.ts` (units), `src/modeling/humanoid.ts` (models), `src/animation/clips.ts` (clips).');
  out.push('');
  out.push('Conventions: 1 unit = one physics cell (about 0.5 m). Model space is +Y up, +Z forward (the way the unit faces), the "L" side is -X.');
  out.push('Rotation channels are radians: `rx > 0` swings a hanging limb backwards and tilts an upright part forwards; `rz > 0` swings a hanging limb towards +X.');
  out.push('A clip channel is `base +-amp @phase`: `angle = base + amp * sin(2 pi (harmonic * cycle + phase))`.');
  out.push('');
  out.push('To look at a model: `npm run ai -- shot --query "?demo=models" --hide-hud --out ai-out/models.png` (each unit in every clip, left to right in clip-id order).');
  out.push('');
  out.push('| Unit | Era | Role | Triangles | Vertices | Joints | Height |');
  out.push('|---|---|---|---|---|---|---|');
  const built = UNITS.map((u) => ({ u, b: buildModel(u.model) }));
  for (const { u, b } of built) {
    out.push(`| ${u.id} | ${u.era} | ${u.role} | ${b.indexCount / 3} | ${b.vertexCount} | ${b.jointNames.length} | ${f(b.height)} |`);
  }
  for (const { u, b } of built) {
    out.push('');
    out.push(`## ${u.id} (${u.era})`);
    out.push('');
    out.push(u.role);
    out.push('');
    out.push(`Mesh: ${b.indexCount / 3} triangles, ${b.vertexCount} vertices, ${b.jointNames.length} joints, ${f(b.height)} units tall.`);
    const low = buildModel(u.lowModel);
    out.push('');
    out.push(`Low-detail LOD (same skeleton, drawn beyond the crowd's lodDistance): ${low.indexCount / 3} triangles, ${low.vertexCount} vertices, ${u.lowModel.parts.length} parts.`);
    out.push('');
    out.push('### Skeleton');
    out.push('```');
    out.push(jointTree(u.model.joints));
    out.push('```');
    out.push('');
    out.push('### Parts');
    out.push('| Part | Shape | Size | Joint | Colour | Notes |');
    out.push('|---|---|---|---|---|---|');
    out.push(partRows(u.model.parts));
    out.push('');
    out.push('### Animation clips');
    u.clips.forEach((c, id) => {
      out.push('');
      out.push(`#### clip ${id}: ${c.name} (${f(c.freq)} cycles/s at speed 1)`);
      out.push('| Joint | Channels |');
      out.push('|---|---|');
      out.push(clipRows(c));
    });
  }
  out.push('');
  return out.join('\n');
}
