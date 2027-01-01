# 0.9 scope: "characters and towns" (internal planning, never published)

Agreed with the owner 2027-01-01. What outside games asked for and could only work around. Multiplayer, save and load moved to 0.10 (PLAN_0.10.md); completeness and API freeze to 0.11; then 1.0.
A game pinned to `^0.8.x` does not pick 0.9.0 up by itself.

## A. Many separate objects without merging by hand (DONE 2027-01-01: render/batch.ts, render/merge.ts, tools/fixtures/objects-bench.js)

- Still open, only if asked: mirrors (`drawView`) do not batch; prepare still walks every mesh each frame (about 1.5 ms for 5,000).

- Today every `Mesh` is its own draw call, uniform and bind group (a town had to be merged into chunks by hand).
- Aim: meshes that share geometry and material are instanced automatically; static meshes that only share a material can be merged by one call (`scene.merge(group)`), with culling per chunk and picking still per object.
- Measure FIRST: a benchmark page with 5,000 separate boxes and a town-like mix; record CPU ms and draw calls before and after.

## B. Cloth, hair and rope built in (DONE 2027-01-01: physics/clothSim.ts, physics/cloth.ts, examples/cloth.ts)

- Still open, only if asked: self-collision, a worker or compute solver (CPU is about 1 ms per 1,000 points), motion vectors for deforming meshes.

- One particle-and-constraint solver (positions, distance and bend links, pins that follow a node) for ropes, ribbons, hair strands, capes and skirts; capsule and sphere colliders taken from a rig, plus the ground; wind.
- Builders: rope/ribbon, strand hair on a scalp, a cloth grid, a skirt on a waist. Draws through `geometry.touch(first, count)` (0.8.92).
- CPU first, one worker-friendly pure solver, testable headlessly; move to compute only if measured to need it.
- Check with `idev eval` numbers (link stretch, penetration depth, ms per 1,000 points) and look at it: a dancer in a skirt with long hair.

## Maybe (only if asked again)

- Cascaded sun shadows with far maps refreshed less often (a driving game asked).
- Motion vectors for vertex-deformed meshes.

## Order

1. A's benchmark, then A. 2. B's solver with rope, then hair, then cloth and skirt. 3. Docs, an example of the engine's own (not a copy of any user's game), smoke.
