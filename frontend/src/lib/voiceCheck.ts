/**
 * "Is the owner talking?" for one utterance of the Stark window.
 *
 * The browser ears and the local Whisper ears both cut the sentence out of the ring
 * buffer of raw mic audio, and POST it as raw 16-bit mono PCM to /v1/stark/voice/check, which answers { owner, score, too_short? }.
 *
 * The server decides about short clips too: normally they pass (they can't be
 * judged), but not while a send/post/PC action waits for a yes (#81), nor under the
 * owner lock before the owner's voice was clearly heard once.
 * A broken check fails open: it must never make Stark deaf.
 */
import { authHeaders } from './api';
import { hub } from './phone';

/** owner: answer it. short: rejected only because it was too short to judge. */
export type Verdict = { owner: boolean; short: boolean };

const OWNER: Verdict = { owner: true, short: false };
// A hung server must not hang the reply: give up and fail open (the check takes ~0.3 s).
const CHECK_TIMEOUT_MS = 2000;

/** Server voice check of raw 16-bit mono PCM at `rate` Hz. */
export async function checkOwnerPcm(pcm: Int16Array<ArrayBuffer>, rate: number): Promise<Verdict> {
  try {
    const r = await fetch(`${hub()}/v1/stark/voice/check?rate=${rate}&conv=voice`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/octet-stream' }),
      body: pcm,
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    // A refused clip (e.g. a 192 kHz mic is over the rate cap) isn't a pass: judge it
    // like no audio, so it still can't answer a pending yes (#81).
    if (!r.ok && pcm.length) return checkNoAudio();
    const d = await r.json();
    console.info('[stark] voice check', d.score);
    return { owner: d.owner !== false, short: d.too_short === true };
  } catch (e) {
    console.warn('[stark] voice check failed:', e);
    return OWNER;
  }
}

/** No audio for an utterance (no mic buffer, or it couldn't be decoded): an empty
 * clip, which the server lets through unless a yes is pending. */
export const checkNoAudio = (): Promise<Verdict> => checkOwnerPcm(new Int16Array(0), 16000);

/** What the window shows for an utterance it didn't act on. */
export function ignoredNote(said: string, v: Verdict): string {
  return v.short
    ? `Didn't act on “${said}”: I haven't heard enough of your voice yet. Say one full sentence, like “yes, please, Stark, go ahead”, or type it.`
    : `Ignored “${said}” (not your voice).`;
}

/** Is this system line one of ignoredNote's? The transcript hides other system lines. */
export const isIgnoredNote = (text: string): boolean =>
  text.startsWith('Didn\'t act on “') || text.endsWith('(not your voice).');
