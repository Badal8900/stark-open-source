import { expect, it } from 'vitest';
import { bestGuess } from './hearing';

const said = (...t: string[]) => bestGuess(t.map((transcript) => ({ transcript })));

it('takes the guess that names a real app', () => {
  expect(said('open crumb', 'open Chrome')).toBe('open Chrome');
  expect(said('oven the visual quote', 'open the visual code')).toBe('open the visual code');
});

it('keeps the first guess when nothing fits better', () => {
  expect(said('what is love', 'what is laugh')).toBe('what is love');
  expect(said('open Gmail', 'open email')).toBe('open Gmail');
  expect(said()).toBe('');
});
