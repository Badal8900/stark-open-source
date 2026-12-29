/**
 * One spoken sentence for the local ears (Whisper), cut straight out of the mic's ring
 * buffer: no recorder to stop, encode and decode again, and the half second before the
 * voice was noticed is still there, so the first word isn't clipped.
 */
import { deviceTimeZone } from './timezone';

/** The last seconds of raw mic audio. `pos` counts every sample ever written. */
export type Ring = { buf: Float32Array; pos: number; rate: number; stop: () => void };

/** Samples [from, to) of the ring; what was already overwritten is left out. */
export function ringSlice(ring: Ring, from: number, to = ring.pos): Float32Array<ArrayBuffer> {
  const start = Math.max(0, Math.floor(from), Math.floor(to) - ring.buf.length);
  const out = new Float32Array(Math.max(0, Math.floor(to) - start));
  for (let i = 0; i < out.length; i++) out[i] = ring.buf[(start + i) % ring.buf.length];
  return out;
}

/** Where the sentence that was just recognised began. The browser's recognizer answers up
 *  to a few seconds after the words, so look back from now for the voice itself: the last
 *  loud stretch, across pauses shorter than 0.7 s. Never before `earliest`. */
export function speechStart(ring: Ring, earliest: number): number {
  const from = Math.max(0, Math.floor(earliest), ring.pos - ring.rate * 6);
  const clip = ringSlice(ring, from);
  const frame = Math.max(1, Math.round(ring.rate / 50)); // 20 ms
  const level: number[] = [];
  for (let i = 0; i + frame <= clip.length; i += frame) {
    let sum = 0;
    for (let j = i; j < i + frame; j++) sum += clip[j] ** 2;
    level.push(Math.sqrt(sum / frame));
  }
  const loud = 0.15 * level.reduce((a, b) => Math.max(a, b), 0);
  let start = level.length - 1;
  while (start > 0 && level[start] <= loud) start--;
  for (let i = start, quiet = 0; i >= 0 && quiet < 35; i--) {
    if (level[i] > loud) [start, quiet] = [i, 0];
    else quiet++;
  }
  return Math.max(from, from + Math.max(0, start) * frame - Math.round(ring.rate * 0.2));
}

const toInt16 = (v: number) => Math.max(-1, Math.min(1, v)) * 32767;

/** 16 kHz mono WAV (what Whisper works in): a third of the upload of a 48 kHz one. */
export function toWav16k(samples: Float32Array, rate: number): Blob {
  const step = rate / 16000;
  const n = Math.floor(samples.length / step);
  const view = new DataView(new ArrayBuffer(44 + n * 2));
  const text = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + n * 2, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    // average the samples each one replaces, so high tones don't fold into speech
    const from = Math.floor(i * step);
    const to = Math.max(from + 1, Math.floor((i + 1) * step));
    let sum = 0;
    for (let j = from; j < to; j++) sum += samples[j];
    view.setInt16(44 + i * 2, toInt16(sum / (to - from)), true);
  }
  return new Blob([view.buffer as ArrayBuffer], { type: 'audio/wav' });
}

/** Words people stop on while thinking of the rest: "and", "to", "because"... A word that
 *  also ends whole sentences ("Mach die Tür zu.") is left out: it would slow those down. */
const STOPPED_ON = [
  'a an the and or but so because if when then than to of for from with in on at by about my your is are um+ uh+ er+ hmm+ like maybe',
  'too', // how Whisper hears a last "to"
  'und oder aber weil dass wenn für mit von der den dem eine einen meine meinen', // German
  'y o pero porque que de del para con por en el los las un una mi', // Spanish
  'et ou mais du des pour avec dans le les une mon', // French
  'e ma perché che di per il', // Italian
  'mas com em um uma', // Portuguese
  'of maar omdat het een van met voor naar', // Dutch
  'i lub ale że z w na', // Polish
  'и или но что чтобы в на с для к', // Russian
  'і й або але що щоб', // Ukrainian
  've veya ama için ile', // Turkish
  'और या लेकिन', // Hindi
].join(' ').replace(/ /g, '|');
// \b only knows a-z, so the word's start is spelled out
const UNFINISHED = new RegExp(`(?:^|[^\\p{L}\\p{M}])(?:${STOPPED_ON})[^\\p{L}\\p{M}\\p{N}]*$`, 'iu');

/** Does this read as a whole sentence? Then there's no need to wait the full pause. */
export function soundsFinished(text: string): boolean {
  const t = text.trim();
  return /[.!?…।。！？؟۔]["”'’»」]?$/.test(t) && !/(\.\.\.|…)["”'’»」]?$/.test(t) && !UNFINISHED.test(t);
}

/** The first part of a reply to say, if a long first sentence has a natural break: its
 *  voice is ready sooner than the whole sentence's. '' when there is none yet. */
export function firstClause(text: string): string {
  return text.match(/^[^.!?…।]{8,}?[^\d\s][,;:](?=\s)/)?.[0] ?? '';
}

/** How long to stay quiet before a finished sentence is answered: well under the pause
 *  set in Settings, which stays the limit for one that sounds unfinished. */
export const finishedPauseMs = (pauseMs: number): number => Math.max(500, pauseMs * 0.4);

/** The words to act on: what this PC's big model heard, or the browser's when that is
 *  missing. One word ("yes", "send") stays the browser's: alone, Whisper guesses. */
export function betterHeard(browser: string, pc: string): string {
  return browser.trim().split(/\s+/).length > 1 && /[\p{L}\p{N}]/u.test(pc) ? pc.trim() : browser;
}

/** Runs one job at a time and, of those that wait, only the newest: half a sentence isn't
 *  worth writing down once there is more of it. The skipped ones give *instead*. */
export function newestOnly<T>(instead: T) {
  let last: Promise<unknown> = Promise.resolve();
  let turn = 0;
  return (job: () => Promise<T>): Promise<T> => {
    const mine = ++turn;
    const result = last.then(() => (mine === turn ? job() : instead));
    last = result.catch(() => undefined);
    return result;
  };
}

/** Runs one job at a time. `run` starts at once when nothing is running, and otherwise
 *  waits its turn; check `busy` first for a job that isn't worth queueing. */
export function oneAtATime() {
  let last: Promise<unknown> | null = null;
  return {
    busy: () => last !== null,
    run<T>(job: () => Promise<T>): Promise<T> {
      const result = last ? last.then(job, job) : job(); // a failed job doesn't stop the next
      last = result;
      const done = () => {
        if (last === result) last = null;
      };
      result.then(done, done);
      return result;
    },
  };
}

/** Does this browser point to somebody who speaks only English? Every language it lists
 *  has to be English, and nothing may point to India: many there run in US English. */
export function onlyEnglish(
  languages: readonly string[] = navigator.languages,
  timeZone: string = deviceTimeZone(),
): boolean {
  if (!languages.length || /^Asia\/(Kolkata|Calcutta)$/.test(timeZone)) return false;
  return languages.every((l) => /^en\b/i.test(l) && !/-IN$/i.test(l));
}

/**
 * The language Whisper should expect; '' lets it work that out, which takes as long as
 * writing the sentence down. en-IN is what everybody starts with, and Settings doesn't
 * offer every language, so it only means English for somebody who speaks nothing else.
 */
export function sttLanguage(lang: string, english: boolean): string {
  return lang === 'en-IN' && !english ? '' : lang.split('-')[0];
}
