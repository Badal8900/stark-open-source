import { describe, expect, it, vi } from 'vitest';
import { betterHeard, finishedPauseMs, firstClause, newestOnly, onlyEnglish, oneAtATime, ringSlice, soundsFinished, speechStart, sttLanguage, toWav16k, type Ring } from './utterance';

const ring = (size: number, written: number): Ring => {
  const r: Ring = { buf: new Float32Array(size), pos: written, rate: 16000, stop: () => undefined };
  for (let i = 0; i < written; i++) r.buf[i % size] = i;
  return r;
};

describe('ringSlice', () => {
  it('reads across the wrap', () => expect([...ringSlice(ring(8, 11), 6)]).toEqual([6, 7, 8, 9, 10]));
  it('leaves out what was overwritten', () => expect([...ringSlice(ring(4, 10), 0)]).toEqual([6, 7, 8, 9]));
  it('starts at the first sample', () => expect([...ringSlice(ring(8, 3), -5)]).toEqual([0, 1, 2]));
});

it.each([48000, 44100, 16000])('writes a second of %i Hz audio as a second of 16 kHz WAV', async (rate) => {
  const wav = new DataView(await toWav16k(new Float32Array(rate).fill(0.5), rate).arrayBuffer());
  expect(wav.byteLength).toBe(44 + 16000 * 2);
  expect(wav.getUint32(24, true)).toBe(16000);
  expect(wav.getUint32(40, true)).toBe(32000);
  expect(wav.getInt16(44 + 31998, true)).toBe(16383);
});

describe('soundsFinished', () => {
  it.each(['What time is it?', 'Open Safari.', 'Yes!', 'आज मौसम कैसा है।', '今日の天気はどうですか？', '今天天气怎么样。', 'كيف الطقس اليوم؟', 'Mach die Tür zu.', 'Was ist das?', '¿Por qué?', 'Какая сегодня погода?', 'Ouvre le café.'])('answers at once: %s', (t) =>
    expect(soundsFinished(t)).toBe(true),
  );
  it.each(['Remind me to.', 'Remind me too.', 'I want to open...', 'Tell me about the', 'So, um.', 'Öffne den Browser und.', 'Abre el navegador y.', 'Ouvre le navigateur et.', 'Ricordami domani di.', 'Abra o navegador e.', 'Herinner mij aan het.', 'Открой браузер и.', 'Tarayıcıyı aç ve.', 'ब्राउज़र खोलो और।', ''])('waits for the rest: %s', (t) =>
    expect(soundsFinished(t)).toBe(false),
  );
});

it('starts a long reply at its first natural break', () => {
  expect(firstClause('A rainbow forms when sunlight hits raindrops, and it splits')).toBe('A rainbow forms when sunlight hits raindrops,');
  expect(firstClause('Yes, sir, the door is')).toBe(''); // too short to be worth a break
  expect(firstClause('It is sunny in Phoenix today. Tomorrow, rain')).toBe('');
  expect(firstClause('The total distance is about 384, 400 km')).toBe('');
});

it('keeps the pause from Settings in charge', () => {
  expect(finishedPauseMs(1600)).toBe(640);
  expect(finishedPauseMs(800)).toBe(500);
  expect(finishedPauseMs(3000)).toBe(1200);
});

it.each([
  ['US English', ['en-US', 'en'], 'America/New_York', true],
  ['British English', ['en-GB', 'en-US', 'en'], 'Europe/London', true],
  ['Spanish first', ['es-ES', 'en'], 'Europe/Madrid', false],
  ['German further down', ['en-US', 'en', 'de'], 'Europe/Berlin', false],
  ['Hindi further down', ['en-US', 'hi'], 'America/New_York', false],
  ['Indian English further down', ['en-US', 'en-IN'], 'Europe/London', false],
  ['US English in India', ['en-US', 'en'], 'Asia/Kolkata', false],
  ['the same by its older name', ['en-US'], 'Asia/Calcutta', false],
  ['a browser that says nothing', [], 'America/New_York', false],
])('only English? %s', (_, languages, timeZone, expected) => expect(onlyEnglish(languages, timeZone)).toBe(expected));

it('forces English only on somebody who speaks nothing else', () => {
  expect(sttLanguage('en-IN', true)).toBe('en');
  expect(sttLanguage('en-IN', false)).toBe('');
  expect(sttLanguage('pt-BR', false)).toBe('pt'); // chosen in Settings
});

it('never runs two drafts at once', async () => {
  const drafts = oneAtATime();
  const started: string[] = [];
  const finish: Record<string, (ok: boolean) => void> = {};
  const draft = (name: string) => () => {
    started.push(name);
    return new Promise<string>((ok, no) => (finish[name] = (well) => (well ? ok(name) : no(new Error(name)))));
  };
  expect(drafts.busy()).toBe(false);
  const first = drafts.run(draft('first'));
  const second = drafts.run(draft('second'));
  await Promise.resolve();
  expect(started).toEqual(['first']);
  expect(drafts.busy()).toBe(true);

  finish.first(false); // a failed one doesn't block the next
  await expect(first).rejects.toThrow('first');
  await vi.waitFor(() => expect(started).toEqual(['first', 'second']));
  expect(drafts.busy()).toBe(true);
  finish.second(true);
  expect(await second).toBe('second');
  await vi.waitFor(() => expect(drafts.busy()).toBe(false));
});

describe('speechStart', () => {
  const rate = 16000;
  // seconds of [voice, seconds] or quiet, one after the other
  const mic = (...parts: Array<[boolean, number]>): Ring => {
    const r: Ring = { buf: new Float32Array(rate * 22), pos: 0, rate, stop: () => undefined };
    for (const [voice, s] of parts)
      for (let i = 0; i < s * rate; i++, r.pos++) r.buf[r.pos % r.buf.length] = voice ? 0.3 * Math.sin(i / 8) : 0.002 * Math.sin(i / 5);
    return r;
  };

  it('finds a short command whose words arrive late, not just the last second', () => {
    // "Open the visual code": 1.3 s of voice, recognised 1.5 s after it ended
    const at = speechStart(mic([false, 5], [true, 1.3], [false, 1.5]), 0) / rate;
    expect(at).toBeGreaterThan(4.7);
    expect(at).toBeLessThanOrEqual(5);
  });
  it('keeps words around a small pause, and leaves out talk from long before', () => {
    const at = speechStart(mic([true, 1], [false, 2], [true, 0.5], [false, 0.3], [true, 0.8], [false, 1]), 0) / rate;
    expect(at).toBeGreaterThan(2.7);
    expect(at).toBeLessThanOrEqual(3);
  });
  it('never reaches back past the sentence before', () => {
    expect(speechStart(mic([true, 3]), 2 * rate)).toBe(2 * rate);
  });
  it('copes with an empty microphone', () => expect(speechStart(mic(), 0)).toBe(0));
});

it('starts talking after a short opening', () => {
  expect(firstClause('Got it bro, your timer is set')).toBe('Got it bro,');
});

it('acts on what this PC heard, but keeps a lone word', () => {
  expect(betterHeard('YouTube Colo', ' YouTube kholo. ')).toBe('YouTube kholo.');
  expect(betterHeard('YouTube Colo', '')).toBe('YouTube Colo');
  expect(betterHeard('YouTube Colo', ' ... ')).toBe('YouTube Colo');
  expect(betterHeard('no', 'Yes.')).toBe('no');
});

it('writes down only the newest of the waiting drafts', async () => {
  const newest = newestOnly('');
  const ran: string[] = [];
  const job = (s: string) => async () => (ran.push(s), await Promise.resolve(), s);
  const first = newest(job('What'));
  await Promise.resolve();
  const rest = [newest(job('What is')), newest(job('What is gold'))];
  expect(await Promise.all([first, ...rest])).toEqual(['What', '', 'What is gold']);
  expect(ran).toEqual(['What', 'What is gold']);
});
