# The road to 1.0 (internal planning, never published)

Written 2027-01-02, during 0.12. It gathers what PLAN_0.9.md and PLAN_0.10.md left undone and says what has to happen before 1.0.
The rule: 1.0 fixes the stable API and claims only what has been tried. Anything that only ADDS can come after.

## Left over from 0.9 ("characters and towns")

Both main items shipped (automatic batching and merging; cloth, hair and rope). The rest was marked "only if asked":

| Item | When |
|---|---|
| Mirrors do not batch; every mesh is still walked each frame (about 1.5 ms for 5,000) | after 1.0 |
| Cloth: self-collision, a worker or compute solver, motion vectors for deforming meshes | after 1.0 |
| Cascaded sun shadows (a driving game asked) | after 1.0 |

## Left over from 0.10 ("multiplayer-ready")

Multiplayer in three setups, saved games and host migration shipped.

| Item | When |
|---|---|
| Never tried between two real networks | **before 1.0** (DEVICE_CHECKLIST.md) |
| Multiplayer is still experimental | **before 1.0**, decided by that test |
| Phones, Firefox, Safari, other graphics chips never tried | **before 1.0** |
| Matchmaker not deployed (`PUBLIC_MATCHMAKER` is empty); public relays or invite codes are used | your choice; not needed for 1.0 |
| Prediction for physics-driven vehicles (the driver's machine decides instead) | after 1.0 |
| A car and drone multiplayer demo | after 1.0 |
| `idev mix` (sound balance in a running scene) | after 1.0 |
| In-game text input | after 1.0, unless the device tests leave time |
| AI behaviours and navmesh; drivable planes and boats; undergrowth and biomes; water that flows over terrain | after 1.0 |

## What is left

### 0.12: one way to import (built and tested)

Old import paths removed. A new game built from the installed package found three modeller tools that had never worked there, and gaps in the docs; all fixed.

### 0.13: what real use turns up

- Run DEVICE_CHECKLIST.md and fix what fails. This is the content of the release.
- Decide on multiplayer: stable, or stays experimental in 1.0.
- A fresh assistant, given only the installed package, builds a complete game. The 0.12 test was by an assistant that already knew the engine, so it does not count for this.

### 1.0: the promise

- `tools/api-tiers.json` is final; `npm run api -- --update` one last time.
- README, website and guide say what is stable, what was tested on which devices, and what is not built.
- Full smoke suite, naga check, pack, publish.

Nothing new goes into 1.0 itself.
