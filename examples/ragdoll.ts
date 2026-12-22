import { Engine, Ragdoll } from '../src/index';

// An Euphoria-style active ragdoll: it balances, takes steps when pushed, braces and falls when it cannot recover.
async function main() {
  const engine = await Engine.create(document.getElementById('c') as HTMLCanvasElement);
  const ragdoll = await Ragdoll.create(engine);
  engine.onFrame((dt) => ragdoll.update(dt));
  engine.start();
  (window as unknown as { __started: boolean }).__started = true;
  (window as unknown as { __example: unknown }).__example = { engine, ragdoll };
}

main().catch((e) => {
  document.getElementById('idev-loading')?.remove();
  const el = document.getElementById('err')!;
  el.style.display = 'grid';
  el.textContent = String(e?.message ?? e);
});
