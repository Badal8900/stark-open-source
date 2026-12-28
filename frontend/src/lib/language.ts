/** Hindi words people type or say in Latin letters. None of them is an English word. */
const HINGLISH =
  /\b(kya|kyu|kyun|kyon|hai|hain|nahi|nahin|mujhe|mera|meri|mere|tum|tumhara|aap|aapka|kaise|kaisa|kaun|kahan|kab|karo|karna|kar|raha|rahi|rahe|batao|bata|chahiye|accha|acha|theek|thik|haan|abhi|yaar|bhai|kitna|kitne|aur|mein|hoon|gaya|dikhao|chalao|kholo|bolo|suno|aaj|kal|mausam)\b/gi;

/** Is this sentence Hindi? One Hindi name in an English sentence doesn't make it Hindi. */
export function isHindi(text: string): boolean {
  const words = text.match(/[\p{L}\p{M}]+/gu) ?? [];
  const deva = words.filter((w) => /[\u0900-\u097f]/.test(w)).length;
  return deva > 0 && deva >= words.length / 3;
}

/** "speak Gujarati": the language to switch the window to, or '' when that wasn't asked. */
export function askedLanguage(said: string): '' | 'en-IN' | 'hi-IN' | 'gu-IN' {
  const m =
    /^\W*(?:(?:hey )?(?:stark|ultron)\W+)?(?:please )?(?:(?:speak|talk|reply|answer)(?: to me| with me)?(?: only)?(?: in)?|(?:switch|change)(?: your)?(?: language| voice)?(?: to)?|use(?: an?| the| your)?|add(?: an?)?) (gujarati|gujrati|hindi|english)(?: voice| language| mode)?(?: please| now)?\W*$/i.exec(said) ??
    /^\W*(gujarati|gujrati|hindi|english) (?:me|mein|ma|maa) (?:bolo|bol|baat karo|vaat karo)\W*$/i.exec(said);
  if (!m) return /^\W*ગુજરાતીમાં (બોલો|વાત કરો)\W*$/.test(said) ? 'gu-IN' : '';
  const name = m[1].toLowerCase();
  return name === 'hindi' ? 'hi-IN' : name === 'english' ? 'en-IN' : 'gu-IN';
}

/** Just "yes" or "no" in Hindi or Gujarati script, as the plain word the PC checks for. */
export function plainAnswer(said: string): string {
  const t = said.replace(/[\s.!,।]+$/g, '').trim();
  if (/^(હા|હાં|हा|हां|हाँ|હા જી|हां जी|हाँ जी|जी हां|जी हाँ)$/.test(t)) return 'yes';
  return /^(ના|નહીં|નહિ|ना|नहीं|नहि|नही)$/.test(t) ? 'no' : said;
}

/** The rule for which language to answer in. brief: for Gemma on the phone, which reads its rules slowly. */
export function replyLanguage(lang: string, brief = false): string {
  if (lang === 'pt-BR') return 'Always reply in Brazilian Portuguese, whatever language the request is in. Address the user as "senhor".';
  if (lang === 'es-ES') return 'Always reply in Spanish, whatever language the request is in. Say titles like "sir" in Spanish too.';
  if (lang === 'hi-IN') return 'Reply in simple spoken Hindi written in Devanagari script (keep English tech words in Latin letters).';
  if (lang === 'gu-IN') return 'Always reply in simple spoken Gujarati written in Gujarati script (keep English tech words in Latin letters).';
  if (brief) return 'Reply in English, or in Devanagari if the user speaks Hindi.';
  // Hindi in Latin letters ("haan sir") goes to the English voice and comes out mangled.
  return (
    'Reply in English. If the user speaks Hindi or Hinglish, reply in simple Hindi written in Devanagari script ' +
    '(keep English tech words in Latin letters). Never write Hindi words in Latin letters: the voice cannot say them.'
  );
}

/** Added to the rules for one answer: the language of what was just said, so earlier talk in another one doesn't decide. */
export function replyIn(said: string, lang: string): string {
  if (!/^en/.test(lang)) return ''; // the others are chosen in Settings
  const words = said.match(/[\p{L}\p{M}]+/gu) ?? [];
  if (!words.length) return '';
  const hinglish = said.match(HINGLISH)?.length ?? 0;
  if (isHindi(said) || (hinglish >= 2 && hinglish >= words.length / 4) || (hinglish === 1 && words.length <= 3))
    return ' The user just spoke Hindi: answer this in simple Hindi, in Devanagari script.';
  if (words.some((w) => /[^\p{Script=Latin}\p{M}\u0900-\u097f]/u.test(w))) return ' Answer in the language of the user’s last message.';
  return ' The user just spoke English: answer this in English only, whatever language was used earlier.';
}
