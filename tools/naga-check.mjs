// Check the engine's shaders with NAGA, the shader compiler of Firefox (wgpu), Deno and native wgpu apps.
// Chrome compiles WGSL with Tint, which accepts things Naga rejects (we once shipped a sim.wgsl that Naga could not turn into HLSL:
// "Pipeline constant error ... ExpressionAlreadyInScope"). This assembles the modules exactly like the engine does, applies the
// pipeline-constant (override) sets the engine uses, and runs Naga's override processing + validation + HLSL writer on each entry point.
//
//   node tools/naga-check.mjs            (needs a Rust toolchain: cargo; the first run compiles naga, about 1-2 minutes)
//
// Add a module here when you add a shader with entry points the engine compiles.
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { mkdirSync, writeFileSync } from 'node:fs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shaders = join(root, 'src', 'shaders');
const r = (n) => readFileSync(join(shaders, n), 'utf8').replace(/\r\n/g, '\n');
const cargo = spawnSync('cargo', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' });
if (cargo.status !== 0) { console.log('naga-check: cargo not found, skipped (install Rust to run it).'); process.exit(0); }

const crate = join(root, 'tools', 'naga-check');
const build = spawnSync('cargo', ['build', '--release', '--manifest-path', join(crate, 'Cargo.toml')], { encoding: 'utf8', shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
if (build.status !== 0) { console.log('naga-check: build failed\n' + build.stderr.slice(-1500)); process.exit(1); }
const exe = join(crate, 'target', 'release', 'naga-check' + (process.platform === 'win32' ? '.exe' : ''));

const WG = 128;                                     // particles.ts WG default
const wg = (s) => s.replaceAll('@workgroup_size(64)', `@workgroup_size(${WG})`);
const T9 = r('terrain_height.wgsl').replace('@binding(7)', '@binding(9)').replace('@binding(8)', '@binding(10)');
const common = r('common.wgsl'), boat = r('boat.wgsl'), nb = r('grid_neighbors.wgsl'), fc = r('fluid_common.wgsl'), noise = r('noise.wgsl'), pbr = r('pbr.wgsl'), sh = r('shadow.wgsl');

// [name, source, [[entry, stage, constants...]]]
const MODULES = [
  ['sim', wg(common + '\n' + boat + '\n' + nb + '\n' + T9 + '\n' + r('sim.wgsl')), [['main', 'compute'], ['main', 'compute', 'BONDS=1', 'SLEEP=1'], ['main', 'compute', 'BONDS=1', 'SLEEP=0'], ['main', 'compute', 'BONDS=1', 'MIXED=1']]],
  ['particle_edit', wg(r('particle_edit.wgsl')), [['removeA', 'compute'], ['removeB', 'compute'], ['place', 'compute']]],
  ['ownership', r('ownership.wgsl'), [['main', 'compute']]],
  ['ownership_paint', r('ownership_paint.wgsl'), [['main', 'compute']]],
  ['particle_query', wg(r('particle_query.wgsl')), [['main', 'compute']]],
  ['rigid_member', wg(common + '\n' + nb + '\n' + T9 + '\n' + r('rigid_member.wgsl')), [['main', 'compute']]],
  ['crowd_update', common + '\n' + nb + '\n' + r('terrain_height.wgsl') + '\n' + r('crowd_update.wgsl'), [['main', 'compute']]],
  ['crowd_ragdoll', r('terrain_height.wgsl') + '\n' + r('crowd_ragdoll.wgsl'), [['blast', 'compute'], ['spawn', 'compute'], ['step', 'compute'], ['emit', 'compute']]],
  ['scene', [fc, noise, pbr, sh, boat, r('fluid_scene.wgsl')].join('\n'), [['fs_scene', 'fragment']]],
  ['solid', [fc, noise, pbr, sh, r('fluid_solid.wgsl')].join('\n'), [['fs', 'fragment']]],
  ['impostor_bake', r('impostor_bake.wgsl'), [['vs', 'vertex'], ['fs', 'fragment']]],
  ['impostor', [fc, noise, pbr, sh, r('impostor.wgsl')].join('\n'), [['vs', 'vertex'], ['fs', 'fragment']]],
  ['impostor_cull', r('impostor_cull.wgsl'), [['main', 'compute']]],
  ['crowd_order', r('crowd_order.wgsl'), [['main', 'compute']]],
  ['velocity', r('velocity.wgsl'), [['vsFull', 'vertex'], ['fsCamera', 'fragment'], ['vsRigid', 'vertex'], ['vsSkin', 'vertex'], ['vsSoft', 'vertex'], ['fsMoved', 'fragment']]],
  ['motion_blur', r('motion_blur.wgsl'), [['vs', 'vertex'], ['fsTile', 'fragment'], ['fsBlur', 'fragment']]],
  ['taa', fc + '\n' + r('taa.wgsl'), [['fs', 'fragment']]],
  ['composite', [fc, noise, sh, r('fluid_composite.wgsl')].join('\n'), [['fs', 'fragment']]],
  ['bloom', r('bloom.wgsl'), [['vs', 'vertex'], ['fsPre', 'fragment'], ['fsDown', 'fragment'], ['fsUp', 'fragment']]],
  ['mesh', [fc, noise, pbr, sh, r('mesh.wgsl')].join('\n'), [['vs', 'vertex'], ['vsSkin', 'vertex'], ['fs', 'fragment'], ['fsBlend', 'fragment']]],
  ['mesh_shadow', r('mesh_shadow.wgsl'), [['vs', 'vertex'], ['vsSkin', 'vertex']]],
  ['crowd_mesh', [fc, noise, pbr, sh, r('crowd_mesh.wgsl')].join('\n'), [['fs', 'fragment']]],
  ['softmesh_draw', [fc, noise, pbr, sh, r('softmesh_draw.wgsl')].join('\n'), [['fs', 'fragment'], ['fsGlass', 'fragment']]],
];

const dir = join(tmpdir(), 'idev-naga-check');
mkdirSync(dir, { recursive: true });
let failed = 0;
for (const [name, src, entries] of MODULES) {
  const file = join(dir, name + '.wgsl');
  writeFileSync(file, src);
  for (const [entry, stage, ...consts] of entries) {
    const out = spawnSync(exe, [file, entry, stage, ...consts], { encoding: 'utf8' });
    const ok = out.status === 0;
    if (!ok) failed++;
    console.log((ok ? 'PASS  ' : 'FAIL  ') + name + ' ' + entry + (consts.length ? ' [' + consts.join(' ') + ']' : '') + (ok ? '' : '\n      ' + out.stdout.trim().slice(0, 600)));
  }
}
console.log(failed ? `\n${failed} naga failure(s)` : '\nall shaders pass naga (override processing, validation, HLSL)');
process.exit(failed ? 1 : 0);
