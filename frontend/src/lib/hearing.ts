/**
 * The recogniser offers a few guesses for each sentence, best first by sound alone. Pick
 * the one that makes sense as something said to Stark: "open crome" sounds as good as
 * "open Chrome", but only one of them is an app.
 */
const KNOWN =
  /\b(stark|chrome|edge|youtube|gmail|whats ?app|vs code|visual studio code|visual code|notepad|spotify|instagram|facebook|telegram|google|calculator|settings|desktop|downloads?|excel|word|powerpoint|shopify|chatgpt|wi-?fi|bluetooth|volume|brightness|screenshot|reminder|timer|alarm|calendar|weather|e?mails?|workflow|automation|python|website)\b/gi;
const DOING =
  /\b(open|close|play|pause|stop|search|find|send|write|read|type|click|scroll|remind|set|turn|start|run|create|make|build|show|tell|call|download|delete|kholo|khol|band|karo|kar do|chalao|bhejo|likho|batao|bana ?o|dikhao)\b/gi;

export type Guess = { transcript: string; confidence?: number };

/** What was most likely said. The first guess wins unless another clearly fits better. */
export function bestGuess(guesses: Guess[]): string {
  const fit = (t: string) => new Set((t.match(KNOWN) ?? []).map((w) => w.toLowerCase())).size * 2 + new Set((t.match(DOING) ?? []).map((w) => w.toLowerCase())).size;
  let best = guesses[0]?.transcript ?? '';
  let most = fit(best);
  for (const g of guesses.slice(1)) {
    const f = fit(g.transcript);
    if (f > most) [best, most] = [g.transcript, f];
  }
  return best;
}
