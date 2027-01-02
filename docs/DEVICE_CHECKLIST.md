# Real-device checklist (internal, never published)

For 1.0. About 30 minutes. Everything runs from the live website, so nothing needs installing: https://idev-games.github.io/iDev-Engine/

For each failure, note the device, the browser and its version, the page, the exact error text, and a screenshot if you can.

## 1. Does it run?

Mark each: **OK** / **slow** / **wrong picture** / **error** / **won't start**.

| Page | Your PC, Chrome or Edge | Firefox | Safari (Mac or iPhone) | Android phone |
|---|---|---|---|---|
| `examples/quickstart.html` (walk, collect cubes) | | | | |
| `examples/physics.html` (crates, wrecking ball) | | | | |
| `examples/cloth.html` (flag, hair, cape) | | | | |
| `examples/crowd.html` (1,200 soldiers) | | | | |
| `examples/world.html` (the heavy one) | | | | |
| `examples/net.html?local` (multiplayer, one device) | | | | |

Safari needs version 26 or newer. If a browser says it has no WebGPU, write down its version: that is a result too.

Look for: black or flickering surfaces, missing shadows, smearing behind moving things, text cut off.

## 2. Phone only

- [ ] The page fits the screen, with no side scrolling.
- [ ] Touch controls appear (left stick, right look area, buttons) and you can move in quickstart.
- [ ] Turning the phone sideways and back does not break the picture.
- [ ] Sound starts after the first tap (if the page has sound).
- [ ] After five minutes in the world demo: is the phone hot, or has it slowed down?
- [ ] Switch to another app for 30 seconds and come back. Does it carry on?

## 3. Multiplayer between two networks

This is the important one: host migration has only ever been tested on one PC through a relay. Here the two devices connect directly.

Use your PC on home broadband and a phone on **mobile data** (Wi-Fi off).

1. PC: open `examples/net.html`, choose **Host a game**, and note the room code.
2. Phone: open the same page, choose **Join a game**, and type the code.
   - [ ] It connects. Seconds it took: ____
3. Play for two minutes.
   - [ ] Both see each other move. Smooth, jerky, or jumping?
   - [ ] Scores match on both screens.
4. Note both scores, then **close the host's tab** on the PC.
   - [ ] The phone shows "The host left: finding a new one..." and then carries on. Seconds: ____
   - [ ] The phone's score is the same as before.
5. PC: join the same room again.
   - [ ] It connects to the phone, which is now the host.
6. On the phone, switch to another app for 20 seconds.
   - [ ] What does the PC do? (Take over, freeze, or disconnect.)
7. Repeat steps 1 to 4 the other way round: phone hosts, PC joins.

If it will not connect at all, that can be the mobile network blocking direct connections. Try the phone on a friend's Wi-Fi and record both results.

## 4. A second computer (if you can borrow one)

Different graphics chip matters most: an AMD or Intel one, or a laptop without a separate card.

- [ ] Run section 1 on it. Write down the graphics chip.
