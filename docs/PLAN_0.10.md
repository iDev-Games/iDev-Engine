# 0.10 scope: "multiplayer-ready" (internal planning, never published)

**Decided 2027-01-02: 0.10.0 is multiplayer and saved games ONLY.** Everything else once listed for it (the UI toolkit with text input, navmesh and AI behaviours, plane and boat, understorey and biomes, mobile tiers measured on a real device, flowing water and the API freeze) is 0.11 or later.

Was 0.9 until 2027-01-01, when 0.9 became "characters and towns" (PLAN_0.9.md). The text below still says 0.9 / 0.10 in places: read one release later.

Direction (from the owner): no editor. The engine is built for AI assistants: one loop where code, models, sound and measurement all live.
So every new primitive must be (a) describable as plain data/code, (b) runnable headlessly, (c) come with a look-and-measure command.
1.0 is judged by "can a fresh assistant build a complete game from `docs/AI_GUIDE.md` alone".

Releases left: 0.9 (this), 0.10 (completeness + freeze), then 1.0.

## A. Entity and scene spec (the foundation; save and netcode both read it)

- `Scene spec` = plain JSON-able object: `{ entities: [{ id, kind, components: {...} }], world: {seed, edits: [...] } }`. An AI writes and diffs it.
- `engine.scene.spawn(kind, data) / despawn(id) / get(id) / query(components)`; stable string ids (`'player:1'`, `'tree:x,z'`), never object identity.
- Kinds are registered by the game (`engine.kinds.register('car', { spawn, serialize, apply, replicate })`). Built-in kinds: player, vehicle, drone, pickup, door, tree-edit.
- A kind declares which fields are `saved`, which are `replicated` (and how: position/rotation interpolated, enums as events), which are local only.
- Deliverable check: `idev eval` can spawn a spec, snapshot it, despawn everything, restore, and diff to zero.

## B. Save and load

- `engine.save.snapshot()` -> spec (A) + world edits (chopped trees, placed props, door/lock state, inventory, time of day).
- Versioned (`v: 1`), forward-compatible (unknown kinds are kept, not dropped), JSON text so it can go to localStorage, a file or a server.
- World edits are recorded as a log keyed by deterministic ids, so the endless world stays endless: only edits are stored.
- Measure: `idev eval` round-trip test; size and time of a snapshot printed.

## C. Networking (authoritative host, casual scale)

Target: 2-16 players, co-op/casual. Not a large-scale MMO.

- GPU simulation is not deterministic across machines, so NO lockstep/rollback. Authoritative state sync instead.
- `Transport`: WebSocket client and a ~200 line Node relay/host (`tools/netserver.mjs`) with rooms. WebRTC optional later.
- `Replication`: host owns the entity table from (A); clients get snapshots at 10-20 Hz, interpolate remote entities (100 ms buffer), predict and reconcile the local player and vehicle.
- Heavy GPU effects (fluid, particles, crowds, grass) stay local and cosmetic; only EVENTS cross the wire ("explosion at", "tree chopped", "shot fired").
- Input: clients send input frames; host applies them to the player/vehicle/drone controllers.
- Sample: world demo `?net=host` / `?net=join&room=x`: two players, one car, one drone, a chopped tree both see.
- Measure (headless, so an AI can verify it): `idev net --clients 2 --seconds 20 --latency 80 --loss 2` launches the host and N headless browsers
  with simulated latency/loss, then prints per-client position error vs host (mean/p95/max), snapshot bytes/s, reconnect result, and saves one
  screenshot per client. Fails the run if error exceeds a budget in `tools/budgets.json`.
- Honest unknowns: prediction of the 4x4 (suspension is GPU-sim) may need a simplified predictor; drone is easy (kinematic).

## D. Sound: audition and measure (DONE in 0.8.0: `Sfx.render`, `idev sound`, `analyze.ts`, `catalog.ts`; see AI_GUIDE; left for 0.9: the mix check at fixed moments in a running scene, `idev mix`, and baselines)

Today: `Sfx` builds live WebAudio node graphs on the real-time context (explosion, gunshot, footstep, chirp, setEngine, setDrone, setWind...). Nothing renders
a sound to samples, so nothing can be inspected without a speaker. An assistant cannot hear, so audition = pictures + numbers + comparison.

Work:
1. **Render offline.** Refactor each synth so it can run on any `BaseAudioContext` (it takes the context and destination as arguments); `sfx.render(name, opts, seconds) -> AudioBuffer` runs it in an `OfflineAudioContext`. Looping/continuous sounds (`setEngine`, `setDrone`, `setWind`, `setRain`) render with a parameter script ("rpm 800->6000 over 4 s"). This is the main cost: every synth in `sfx.ts`/`ambience.ts` needs the change, and a few use real-time-only things (check each).
2. **`idev sound <name> [--opts json] [--seconds n] [--out file.wav]`** (headless browser, like `inspect`). Prints JSON and writes:
   - `sound.<name>.png`: waveform + log spectrogram (so I can LOOK at it) and a band-energy bar strip.
   - the `.wav` (the user can listen; we can diff it).
3. **Metrics** in the JSON: duration, peak and true-peak dBFS, RMS and integrated loudness (LUFS-style), clipping count, DC offset, silence head/tail, attack time (10-90%), decay time (T60), spectral centroid/rolloff/flatness, energy per band (sub, low, mid, presence, air), dominant pitch(es) and stability for tonal sounds, loop seam click score for loops.
4. **Compare**: `idev sound <name> --ref real.wav` prints spectral distance, loudness difference, envelope difference, and a side-by-side spectrogram. Same idea as `inspect` against a reference image.
5. **Lint**, like the modeller lints: clipping, DC, a click at the start/end, unintended silence, too quiet/loud against a bus target, loop seam, harsh resonance spike.
6. **Mix check**: `idev mix --page examples/world.html --at "dawn,noon,dusk,night,driving,flying"` captures the master output at fixed situations (tap on the master gain into an analyser/recorder) and prints per-bus levels and the master spectrogram, so balance problems (drone whine vs wind vs engine) are numbers, not guesses. Baseline `--save` / `--baseline` diff like `tour`.
7. Docs: AI_GUIDE "Sound: audition and measure" with the exact commands and the target ranges (e.g. footsteps -28..-20 LUFS, master peak < -1 dBFS).
- Honest limits: metrics tell us a sound is clipping, dull, or too loud; they do NOT tell us it sounds good. The user stays the final ear, and the reference compare is the way to steer toward a real recording.
- Order: step 1-3 first (they unlock everything else), then lint, then compare, then mix.

## E. Docs and tests that belong to 0.9

- AI_GUIDE sections: Scene spec, Save, Networking (with the `idev net` command), Sound measure.
- Smoke: `scene round-trip`, `save/load`, `net 2 clients` (loopback), `sound render`.
- A "build a complete game from nothing" walkthrough started (golf is smallest) to test the claim; finished in 0.10.

## Not in 0.9 (0.10 or after)

UI toolkit and text input, navmesh/AI behaviours, plane and boat, colour grading and motion blur, understorey and biomes, mobile tiers measured on a real device, API freeze (`@stable`), flowing water. No editor, no visual scripting.

## Decisions, 2027-01-02 (these replace the wording above where they differ)

- `engine.entities` (not `engine.scene.spawn`: `scene` already means meshes). `define` kinds, `spawn/despawn/get/list/read/write`, `setFact` for world edits, `snapshot()/restore()` = save file = join message.
- Authority is per kind: `host` (walkers, drones: send controls, predict, replay after correction) or `owner` (vehicles and anything the physics world steps: the player simulates it and sends state; can be cheated, fine for co-op).
- The host is a player's browser tab; the relay (`tools/netserver.mjs`, `idev-engine relay`) holds no game state. A headless Node host is possible later (physics is pure TS) and is not in 0.10.
- `loopback()` transport with latency / jitter / loss is public: it is how a game tests itself without a server.
- Core (entities, transports, session, relay) drafted and tested in Node; see the order below for what is left: move into `src/net/`, `engine.entities`, world sample `?net=host|join`, `idev net`, smoke tests, AI_GUIDE.

## Order of work

1. A (scene spec) then B (save): small, and C depends on them.
2. D steps 1-3 can run in parallel in time (independent of A-C): sound render and `idev sound`.
3. C (netcode) with the `idev net` harness built FIRST so every change is measurable.
4. D rest, E.

## Status, 2027-01-02: in the engine (src/net, tools/net*.mjs, tools/matchmaker, examples/net.ts)

Owner's direction: a complete suite, so a developer has an option for every kind of game. Three setups, one game code:
serverless (WebRTC; the host is a player), relay (same, through a small server), dedicated (`startGameServer`, Node; MMO-like: sign-in, saving, interest filtering; not sharding or databases).
Introductions for serverless: a Cloudflare Worker on the owner's free plan (docs/draft-net/cloudflare, NOT deployed yet), public Nostr relays (4 of 5 worked; relay.damus.io unreachable here), or copy-paste codes.
No TURN on the owner's account: everyone would use it and it bills past 1,000 GB a month. Developers pass their own `iceServers`.

Tested: Node (session under delay and loss, relay, dedicated server), headless Edge on one PC (codes, relay introduction, relay fallback, public relays 0.7-0.8 s), Worker logic with stand-ins.
Not tested: two real networks, a deployed Worker, anything in a game.

Left for release: deploy the matchmaker and set PUBLIC_MATCHMAKER (src/net/connect.ts); try two real networks; full smoke run.
Not done from the plan: prediction for physics-driven vehicles (owner authority instead); a car / drone multiplayer demo.
