# Changelog

## 0.1.0 - first public preview

- **Library:** `idev-engine` npm package (ES module, no runtime dependencies, `.d.ts` types). `Engine` facade: GPU device, physics world, renderer, camera, frame loop, `addCrowd`.
- **GPU physics:** destructible bonded solids, grains, water, mixed flooding; sparse hashed grid; sleeping; rigid chunk promotion; soft-body truck with wheels.
- **Crowds:** GPU-culled two-LOD skinned soldiers with variation and equipment variants; footman, rifleman, archer, legionary.
- **Procedural modelling:** nine shapes, procedural patterns, `voxelizeModel`; the legionary was rebuilt from a reference with realistic proportions.
- **Active ragdoll:** XPBD articulated solver, muscles, capture-point balance, stepping, bracing, falls.
- **Soft meshes:** skinned render meshes on physics nodes with per-edge tearing (stretch, crush and sliver tests) so fractures stay clean.
- **Demos:** castle siege, units and clips, army march, forest of choppable trees, ragdoll, model inspector, water, grains, truck crash.
- **Tooling:** headless GPU loop (`npm run ai`), model inspector (contact sheets, proportion report, reference silhouette comparison), `npm run smoke`.
- **Docs and site:** `docs/AI_GUIDE.md`, generated `docs/MODELS.md`, `llms.txt`, static website in `public/`.
- Removed: the demolition game layer (levels, shop) and the `@idevgames/state-js` dependency. The destruction and siege features remain as demos.
