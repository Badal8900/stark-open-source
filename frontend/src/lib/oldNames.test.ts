import { expect, it } from 'vitest';
import { moveOldNames } from './oldNames';

it('moves saved settings to the new name and never overwrites newer ones', () => {
  const old = 'ult' + 'ron';
  const store = Object.create({
    getItem(k: string) { return (this as Record<string, string>)[k] ?? null; },
    setItem(k: string, v: string) { (this as Record<string, string>)[k] = v; },
    removeItem(k: string) { delete (this as Record<string, string>)[k]; },
  });
  store[`${old}.settings`] = `{"model":"${old}-free","accent":"${old}","lang":"hi-IN"}`;
  store[`${old}.owner`] = 'old';
  store['stark.owner'] = 'new';
  store.other = 'kept';
  moveOldNames(store as Storage);
  expect({ ...store }).toEqual({
    'stark.settings': '{"model":"stark-free","accent":"stark","lang":"hi-IN"}',
    'stark.owner': 'new',
    other: 'kept',
  });
});
