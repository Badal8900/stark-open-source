import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { BrainsPanel, GrowthPanel, OwnerSettings, hello, voiceWord, type Brain, type GrowthInfo } from './Growth';

const info: GrowthInfo = {
  greeting: 'Jay Shree Ram',
  creator: 'Badal',
  learning: { on: true, about_you: 4, topics: 12, lessons: 7, today: 3, today_topics: ['hindi grammar'] },
  voice: { on: true, speaking: false, seconds: 8, needed: 20, progress: 1 },
  backup: '2026-12-28',
};

it('shows what he learned and how far his voice is', () => {
  const html = renderToStaticMarkup(<GrowthPanel info={info} folded={false} onFold={() => undefined} />);
  for (const part of ['3 new today', '12', 'hindi grammar', 'Listening, 8 of 20 s', '2026-12-28']) expect(html).toContain(part);
  expect(voiceWord({ ...info.voice, speaking: true, progress: 40 })).toBe('Yours, 40% learned');
  expect(voiceWord({ ...info.voice, on: false })).toBe('His own');
});

it('offers to change the greeting only with the owner lock on', () => {
  const html = (locked: boolean) => renderToStaticMarkup(<OwnerSettings info={info} locked={locked} onChange={() => undefined} />);
  expect(html(true)).toContain('Change greeting');
  expect(html(false)).not.toContain('Change greeting');
  expect(html(false)).toContain('Only the owner can change it');
});

it('shows each brain, which one answered and which is missing', () => {
  const brains: Brain[] = [
    { role: 'talk', model: 'a:4b', for: 'talking', ready: true },
    { role: 'think', model: 'b:8b', for: 'hard problems', ready: false },
  ];
  const html = renderToStaticMarkup(<BrainsPanel brains={brains} last="a:4b" folded={false} onFold={() => undefined} />);
  expect(html).toContain('Talker answered last');
  expect(html).toContain('not downloaded yet');
});

it('greets by the time of day', () => {
  expect(hello('Badal', 9)).toBe('Good morning, Badal');
  expect(hello('Badal', 20)).toBe('Good evening, Badal');
  expect(hello('Badal', 2)).toBe('Still up, Badal?');
});
