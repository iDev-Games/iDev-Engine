/**
 * Scripted input for the AI loop: real key and mouse events (Chrome DevTools `Input.dispatch*`, so the page sees ordinary
 * `keydown` / `pointerdown` / `mousemove`, trusted) with timing, screenshots and checks in between.
 *
 *   node tools/idev.mjs shot --page examples/world.html --script "wait 4000; hold W 2500; hold Space 200; shot after.png; check __example.fps.x > 0" --out end.png
 *   node tools/idev.mjs shot --script @drive.txt            (a file: one step per line or separated by ;, # starts a comment)
 *
 * Steps (keys are names like W, Space, Enter, Shift, Escape, ArrowUp, F1, 1; coordinates are CSS pixels of the page):
 *   wait <ms>                  just let the game run
 *   down <key> | up <key>      press / release (stays down until `up`)
 *   press <key>                down + up with 50 ms between
 *   hold <key> <ms>            down, wait, up
 *   type <text>                one key press per character
 *   move <x> <y>               mouse to a position (a mousemove)
 *   mousedown [button] | mouseup [button]    button left (default), middle, right
 *   click <x> <y> [button]     move + down + up
 *   drag <x1> <y1> <x2> <y2> [ms]   move, press, glide to the end in 10 steps, release
 *   wheel <deltaY>
 *   step <frames> [dt]         advance the game exactly that many frames of dt seconds (default 1/60) with `engine.step`; stops the live loop first, so what follows is deterministic (needs `window.__engine` or `__example.engine`)
 *   shot <file.png>            screenshot at this moment (path relative to where you run the tool)
 *   eval <js>                  run JavaScript in the page; the result goes into `script.log`
 *   check <js expression>      must be truthy, else the step is recorded as failed (`script.failed`) and the tool exits with code 4
 * Everything the script did is in the JSON: `script: { steps, log, shots, failed }`.
 */
import { writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const NAMED = {
  space: [' ', 'Space', 32], enter: ['Enter', 'Enter', 13], return: ['Enter', 'Enter', 13], escape: ['Escape', 'Escape', 27], esc: ['Escape', 'Escape', 27],
  tab: ['Tab', 'Tab', 9], shift: ['Shift', 'ShiftLeft', 16], ctrl: ['Control', 'ControlLeft', 17], control: ['Control', 'ControlLeft', 17], alt: ['Alt', 'AltLeft', 18],
  backspace: ['Backspace', 'Backspace', 8], delete: ['Delete', 'Delete', 46],
  arrowup: ['ArrowUp', 'ArrowUp', 38], arrowdown: ['ArrowDown', 'ArrowDown', 40], arrowleft: ['ArrowLeft', 'ArrowLeft', 37], arrowright: ['ArrowRight', 'ArrowRight', 39],
  '[': ['[', 'BracketLeft', 219], ']': [']', 'BracketRight', 221], ',': [',', 'Comma', 188], '.': ['.', 'Period', 190], '-': ['-', 'Minus', 189], '=': ['=', 'Equal', 187],
};

/** `W` -> { key: 'w', code: 'KeyW', vk: 87, text: 'w' } and so on. Throws for names it does not know. */
export function keyInfo(name) {
  const n = String(name);
  const l = n.toLowerCase();
  if (NAMED[l]) { const [key, code, vk] = NAMED[l]; return { key, code, vk, text: key.length === 1 ? key : l === 'enter' || l === 'return' ? '\r' : undefined }; }
  if (/^f([1-9]|1[0-2])$/.test(l)) { const k = Number(l.slice(1)); return { key: 'F' + k, code: 'F' + k, vk: 111 + k }; }
  if (/^[a-z]$/.test(l)) return { key: l, code: 'Key' + l.toUpperCase(), vk: l.toUpperCase().charCodeAt(0), text: l };
  if (/^[0-9]$/.test(l)) return { key: l, code: 'Digit' + l, vk: l.charCodeAt(0), text: l };
  throw new Error('unknown key "' + name + '"');
}

/** Split a script text into steps: separated by `;` or new lines; `#` starts a comment on a line. Returns arrays of words (the rest of the line stays one string for eval / check). */
export function parseScript(text) {
  const steps = [];
  for (const line of String(text).split(/\r?\n/)) {
    const bare = line.replace(/(^|\s)#.*$/, '');
    // eval / check swallow the whole rest of the line (it may hold semicolons); everything else splits on ;
    const m = /^\s*(eval|check)\s+(.*)$/s.exec(bare);
    if (m) { steps.push({ op: m[1], arg: m[2].trim() }); continue; }
    const parts = bare.split(';');
    for (let i = 0; i < parts.length; i++) {
      const w = parts[i].trim().split(/\s+/).filter(Boolean);
      if (!w.length) continue;
      const op = w.shift().toLowerCase();
      if (op === 'eval' || op === 'check') { steps.push({ op, arg: [w.join(' '), ...parts.slice(i + 1)].join(';').trim() }); break; }   // the rest of the line is JavaScript
      steps.push({ op, args: w });
    }
  }
  return steps;
}

const BUTTONS = { left: 'left', middle: 'middle', right: 'right' };

/** Run a script against a page: `send` is the CDP sender, `evalJs` runs page JavaScript. Fills `out.script`. */
export async function runScript({ text, send, evalJs, sleep, out }) {
  if (text.startsWith('@')) { const f = resolve(text.slice(1)); if (!existsSync(f)) throw new Error('script file not found: ' + f); text = readFileSync(f, 'utf8'); }
  const steps = parseScript(text), log = [], shots = [], failed = [];
  const held = new Set();
  let mx = 0, my = 0;
  const key = async (type, name) => {
    const k = keyInfo(name);
    await send('Input.dispatchKeyEvent', type === 'down' ? { type: k.text ? 'keyDown' : 'rawKeyDown', key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, text: k.text, unmodifiedText: k.text } : { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk });
    if (type === 'down') held.add(name); else held.delete(name);
  };
  let mouseBits = 0;                                // the bits of the buttons held (left 1, right 2, middle 4): a wrong value and the browser sends no pointerdown
  const mouse = (type, x, y, button = 'left', extra = {}) => {
    const bit = button === 'right' ? 2 : button === 'middle' ? 4 : 1;
    if (type === 'mousePressed') mouseBits |= bit; else if (type === 'mouseReleased') mouseBits &= ~bit;
    return send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : BUTTONS[button] ?? 'left', buttons: mouseBits, clickCount: type === 'mouseMoved' ? 0 : 1, ...extra });
  };
  const num = (s, what) => { const v = Number(s); if (!Number.isFinite(v)) throw new Error(`step needs a number for ${what}, got "${s}"`); return v; };
  let n = 0;
  for (const st of steps) {
    n++;
    const a = st.args ?? [];
    try {
      switch (st.op) {
        case 'wait': await sleep(num(a[0], 'ms')); break;
        case 'down': await key('down', a[0]); break;
        case 'up': await key('up', a[0]); break;
        case 'press': await key('down', a[0]); await sleep(50); await key('up', a[0]); break;
        case 'hold': await key('down', a[0]); await sleep(num(a[1], 'ms')); await key('up', a[0]); break;
        case 'type': for (const ch of a.join(' ')) { const nm = ch === ' ' ? 'Space' : ch; await key('down', nm); await sleep(30); await key('up', nm); } break;
        case 'move': mx = num(a[0], 'x'); my = num(a[1], 'y'); await mouse('mouseMoved', mx, my); break;
        case 'mousedown': await mouse('mousePressed', mx, my, a[0]); break;
        case 'mouseup': await mouse('mouseReleased', mx, my, a[0]); break;
        case 'click': mx = num(a[0], 'x'); my = num(a[1], 'y'); await mouse('mouseMoved', mx, my); await mouse('mousePressed', mx, my, a[2]); await sleep(40); await mouse('mouseReleased', mx, my, a[2]); break;
        case 'drag': {
          const x1 = num(a[0], 'x1'), y1 = num(a[1], 'y1'), x2 = num(a[2], 'x2'), y2 = num(a[3], 'y2'), ms = a[4] ? num(a[4], 'ms') : 300;
          await mouse('mouseMoved', x1, y1); await mouse('mousePressed', x1, y1);
          for (let i = 1; i <= 10; i++) { await sleep(ms / 10); await mouse('mouseMoved', x1 + (x2 - x1) * i / 10, y1 + (y2 - y1) * i / 10, 'left', { buttons: 1 }); }
          await mouse('mouseReleased', x2, y2); mx = x2; my = y2; break;
        }
        case 'step': { const f = num(a[0], 'frames'), dt = a[1] ? num(a[1], 'dt') : 1 / 60; const r = await evalJs(`(()=>{const e=window.__example?.engine??window.__engine;if(!e||!e.step)return 'no engine';e.stop();e.step(${dt},${f});return 'ok'})()`); if (r !== 'ok') throw new Error('step: ' + (r?.__error ?? r)); break; }
        case 'wheel': await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: mx, y: my, deltaX: 0, deltaY: num(a[0], 'deltaY') }); break;
        case 'shot': {
          const file = resolve(a[0] || `script-${shots.length + 1}.png`);
          const jpeg = /\.jpe?g$/i.test(file);
          const s = await send('Page.captureScreenshot', jpeg ? { format: 'jpeg', quality: 84 } : { format: 'png' });
          mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, Buffer.from(s.data, 'base64')); shots.push(file); break;
        }
        case 'eval': log.push({ step: n, eval: st.arg, result: await evalJs(st.arg) }); break;
        case 'check': {
          const r = await evalJs('!!(' + st.arg + ')');
          if (r !== true) failed.push({ step: n, check: st.arg, result: r });
          break;
        }
        default: throw new Error('unknown step "' + st.op + '"');
      }
    } catch (e) { failed.push({ step: n, op: st.op, error: String(e.message ?? e) }); break; }
  }
  for (const k of [...held]) { try { await key('up', k); } catch { /* ignore */ } }   // never leave a key stuck down
  out.script = { steps: steps.length, log, shots, failed };
  if (failed.length) process.exitCode = 4;
}
