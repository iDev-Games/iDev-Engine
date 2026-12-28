/**
 * THE SHAPE OF A SPOKEN SENTENCE: when each syllable starts, how long it lasts, how hard it is said and which vowel carries it. One layout drives both the lips
 * (`PersonFace.say`) and the voice (`Sfx.speak`), so the mouth and the sound never drift apart. Pure and seedable, no audio.
 */
export interface Syllable {
  /** Seconds after the start of the sentence. */
  t0: number;
  dur: number;
  /** 0..1: stress (how wide the mouth opens, how loud the vowel is). */
  amp: number;
  /** The vowel of the syllable (a e i o u). */
  vowel: 'a' | 'e' | 'i' | 'o' | 'u';
  /** The consonants said just before the vowel ('' when it starts on the vowel). */
  lead: string;
  /** 0..1 how far through the sentence this syllable is, and whether the sentence asks (?) or exclaims (!). */
  pos: number;
  mood: 'tell' | 'ask' | 'exclaim';
}

/** Lay a sentence out in syllables: about 4.8 a second at `speed` 1 (a vowel group is a syllable, a silent final e is not), a little longer between words, a pause at commas and a longer one at full stops. */
export function layoutSpeech(text: string, speed = 1, rng: () => number = Math.random): Syllable[] {
  const out: Syllable[] = [];
  let at = 0.15;
  const tokens = text.toLowerCase().match(/[a-z']+|[.,;:!?—-]/g) ?? [];
  let mood: Syllable['mood'] = 'tell';
  for (const tok of tokens) {
    if (!/[a-z]/.test(tok)) { at += (/[.!?]/.test(tok) ? 0.45 : 0.25) / speed; if (tok === '?') mood = 'ask'; else if (tok === '!') mood = 'exclaim'; continue; }
    const word = tok.replace(/e$/, (m, off) => (tok.length > 2 && !/[aeiouy]/.test(tok[off - 1] ?? '') && /[aeiouy]/.test(tok.slice(0, off)) ? '' : m));
    const groups: RegExpMatchArray[] = [...word.matchAll(/([^aeiouy']*)([aeiouy]+)/g)];
    if (!groups.length) groups.push(['a', '', 'a'] as unknown as RegExpMatchArray);
    for (const g of groups) {
      const v = g[2], wide = /[aou]/.test(v) ? 1 : /[ey]/.test(v) ? 0.7 : 0.55, dur = (0.1 + 0.09 * wide + 0.05 * rng()) / speed;          // stressed (open) vowels last longer: not a metronome
      const vowel = ((/[aeiou]/.exec(v) ?? ['a'])[0]) as Syllable['vowel'];
      out.push({ t0: at, dur, amp: Math.min(1, Math.max(0.25, wide * (0.8 + 0.4 * rng()))), vowel, lead: g[1] ?? '', pos: 0, mood: 'tell' });
      at += dur + 0.035 / speed;
    }
    at += 0.07 / speed;
  }
  const end = out.length ? out[out.length - 1].t0 + out[out.length - 1].dur : 1;
  for (const s of out) { s.pos = s.t0 / Math.max(0.01, end); s.mood = mood; }
  return out;
}
