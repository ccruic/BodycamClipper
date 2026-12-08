import type { Word, WordRange } from "./types";

/** Lowercase, drop punctuation (keep letters, digits, apostrophes). "Stop!" -> "stop".
 *  Same rule as the engine's Collection search (backend/app/services/search.py). */
export const norm = (s: string) => s.toLowerCase().replace(/[’]/g, "'").replace(/[^\p{L}\p{N}']+/gu, "");

/** Terms separated by commas; each term is a word or a phrase. */
export const parseTerms = (query: string) =>
  query.split(",").map((t) => t.split(/\s+/).map(norm).filter(Boolean)).filter((t) => t.length);

/** Every occurrence of any term, in transcript order. Exact whole words, ignoring case and
 *  punctuation, so the counts match the Collection search. */
export function findMatches(words: Word[], query: string): WordRange[] {
  const terms = parseTerms(query);
  if (!terms.length) return [];
  const w = words.map((x) => norm(x.text));
  const out: WordRange[] = [];
  for (let i = 0; i < w.length; i++) {
    for (const t of terms) {
      if (i + t.length <= w.length && t.every((tok, k) => w[i + k] === tok)) {
        out.push([i, i + t.length - 1]);
        break;
      }
    }
  }
  return out;
}
