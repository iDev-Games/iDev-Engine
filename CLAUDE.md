# iDev Engine - working rules

AI-first web game engine, published as the npm package `idev-engine` (WebGPU, TypeScript, Vite, no asset files: everything is
code). The engine is the product; the castle siege, forest, ragdoll, crowds and model inspector are DEMOS of what it can do (the
old siege game layer was removed for the release). Read `docs/ENGINE_BRIEF.md` (internal planning, never published) for direction
and `docs/AI_GUIDE.md` for how to use, run, look at and measure the engine.

## The documentation rule (non-negotiable)

**After EVERY implementation that adds or changes engine behaviour, update the AI guide in the same piece of work.**
A feature is not finished until an AI reading the docs could use it without reading the source.

0. `docs/QUICKSTART.md` (short, shipped) only when a convention, a headline API or the `idev-engine` command changes; keep it short.
1. `docs/AI_GUIDE.md` (the one source; `docs/guide/` is generated from it) - add/adjust: what the feature is, how to use it (API, URL parameters, keys, hooks), how to
   look at it (the exact `npm run ai -- ...` command), measured performance, and gotchas learned.
2. **Models and animation:** any new/changed unit, part, joint or clip must be in `src/modeling/registry.ts`, then run
   `npm run ai -- docs` to regenerate `docs/MODELS.md` (generated, never edit by hand).
3. New public API goes through `src/index.ts` (and `llms.txt` / the website docs page if it is a headline feature).
4. `docs/ENGINE_BRIEF.md` - update status/roadmap when direction, milestones or measured numbers change.
5. Project memory notes (outside the repo) for decisions and lessons.

## How to work

- Verify by running: `npm run ai -- shot|eval|bench|docs|inspect` (headless GPU browser, prints JSON, takes screenshots;
  `--page examples/crowd.html` opens an example, default is `app.html`).
  Always check `errors` and `pageError`, then LOOK at the screenshot. Never claim a visual result unseen.
- Quality bar: realistic, physically based rendering. Prefer PBR shading, shadows, ambient occlusion, atmosphere and
  procedural materials over stylised shortcuts. No external texture/model files - generate in code.
- Eyes beyond one screenshot: `node tools/idev.mjs timelapse|tour|budget --page examples/world.html` (the day on one sheet with brightness checks; fixed camera places with a baseline diff that is deterministic to <0.3%; frame time against `tools/budgets.json`). Take a `tour --save` baseline BEFORE a rendering change and `--baseline` after it (docs/AI_GUIDE.md "Looking over time").
- Sound: you cannot hear, so look: `node tools/idev.mjs sound [name]` (metrics, lint against per-kind targets, a spectrogram picture, a wav; no name = the whole catalogue as a table; `--ref real.wav`, `--events scene.json`). Any change to `src/audio/` is checked with it and the catalogue stays inside its targets (docs/AI_GUIDE.md "Sound: audition and measure").
- Modelling loop: keep a session (`node tools/live.mjs start`, then `look`; docs/AI_GUIDE.md "Live preview session"): 2-3 s per look instead of 10+. `stop` it when done.
- Models: always check them with `npm run ai -- inspect` (contact sheet + proportions) against a reference image.
- Measure before optimising; benchmark runs vary +-10% and are invalid if the GPU is busy elsewhere.
- Public API: every export is in a tier (`tools/api-tiers.json`). `npm run api` fails when a stable signature changes; `npm run api -- --update` records additions.
- Before saying something works: `npx tsc --noEmit`, `npm run build`, and `npm run smoke` (every demo/example, any error fails). After ANY shader edit also run `node tools/naga-check.mjs` (Firefox compiles WGSL with Naga, which rejects things Chrome's Tint accepts; needs cargo).
- Release checklist: `npm run build:all`, `npm run smoke`, `npm pack --dry-run` (only dist-lib, bin, tools/script.mjs, QUICKSTART, the generated docs/guide/, MODELS, llms.txt, README,
  LICENSE, CHANGELOG ship; never docs/ENGINE_BRIEF.md or docs/AI_GUIDE.md: `prepack` builds docs/guide/ from it), bump the version and CHANGELOG, `npm publish`.

## Gotchas that cost time

- Write files without a BOM (PowerShell `Set-Content -Encoding utf8` adds one and breaks Vite/package.json).
- PowerShell double-quoted strings eat backticks (`` `b `` is backspace) and bash double-quoted strings EXECUTE them: use the editor
  tools or a script file for text containing backticks (a shell quoting accident once corrupted a doc section).
- WGSL reserved words (`meta`, ...) fail shader compilation; check `errors` from the AI loop after every shader edit.
- Never kill all browser processes; the AI loop only stops what it started (and deletes its temp profile; if C: fills up, clear `%TEMP%\idev-browser-*`).
- Particle ids live in `pos.w` (raw u32 bits): every kernel that writes `pos` must preserve them.
- The library must import in Node: no top-level `window` / `document` / `location` use in `src/` outside `main.ts` and `demos/`.
  URL tuning knobs go through `src/core/query.ts` (off unless the page sets `window.__IDEV_URL_PARAMS__`).
