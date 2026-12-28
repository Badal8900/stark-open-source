import { describe, expect, it } from 'vitest';
import { askedLanguage, isHindi, plainAnswer, replyIn, replyLanguage } from './language';

describe('isHindi (which voice reads it)', () => {
  it.each(['आज मौसम अच्छा है', 'YouTube Music खोल दिया, sir', 'नमस्ते'])('Hindi: %s', (t) => expect(isHindi(t)).toBe(true));
  it.each(['The word is नमस्ते, it means hello to you', 'Good morning, sir', '12:30', ''])('not Hindi: %s', (t) => expect(isHindi(t)).toBe(false));
});

describe('replyIn', () => {
  it.each(['What is the weather today?', 'Call me tomorrow', 'Switch to humanoid', 'Play Tum Hi Ho by Arijit Singh on the speaker'])('English: %s', (t) =>
    expect(replyIn(t, 'en-IN')).toMatch(/in English only/),
  );
  it.each(['आज मौसम कैसा है', 'aaj mausam kaisa hai', 'mujhe batao kya time hua', 'kya hai'])('Hindi: %s', (t) =>
    expect(replyIn(t, 'en-IN')).toMatch(/in simple Hindi/),
  );
  it('leaves a language chosen in Settings alone', () => {
    expect(replyIn('What is the weather?', 'hi-IN')).toBe('');
    expect(replyIn('What is the weather?', 'pt-BR')).toBe('');
  });
  it('says nothing about numbers alone', () => expect(replyIn('12', 'en-IN')).toBe(''));
});

describe('replyLanguage (the language chosen in Settings)', () => {
  it.each([['es-ES', 'Spanish'], ['pt-BR', 'Brazilian Portuguese'], ['hi-IN', 'Hindi'], ['gu-IN', 'Gujarati']])('%s, with Gemma too', (lang, name) => {
    expect(replyLanguage(lang)).toContain(name);
    expect(replyLanguage(lang, true)).toBe(replyLanguage(lang)); // Gemma answered Portuguese in English
    expect(replyIn('¿Qué tiempo hace hoy?', lang)).toBe(''); // nothing pulls it back to English
  });
  it('English stays English', () => {
    expect(replyLanguage('en-IN')).toContain('Reply in English.');
    expect(replyLanguage('en-IN', true)).toContain('Reply in English,');
  });
});

describe('speaking Gujarati', () => {
  it.each([
    ['Speak in Gujarati', 'gu-IN'],
    ['Hey Stark, speak Gujarati please', 'gu-IN'],
    ['gujarati ma bolo', 'gu-IN'],
    ['ગુજરાતીમાં બોલો', 'gu-IN'],
    ['switch to Hindi', 'hi-IN'],
    ['speak English', 'en-IN'],
    ['What does Gujarati food taste like?', ''],
    ['translate this to Gujarati', ''],
  ])('%s', (said, lang) => expect(askedLanguage(said)).toBe(lang));
  it('hears a plain yes and no', () => {
    expect(plainAnswer('હા.')).toBe('yes');
    expect(plainAnswer('ના')).toBe('no');
    expect(plainAnswer('હા, પણ કાલે')).toBe('હા, પણ કાલે');
  });
});
