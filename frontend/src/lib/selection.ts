import type { Word, WordRange } from "./types";

const wordEl = (n: Node | null): HTMLElement | null =>
  (n instanceof HTMLElement ? n : n?.parentElement)?.closest<HTMLElement>("[data-i]") ?? null;

/** Current DOM text selection inside `container` -> inclusive word range, or null. */
export function getSelectionWordRange(container: HTMLElement): WordRange | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const r = sel.getRangeAt(0);
  if (!container.contains(r.commonAncestorContainer)) return null;
  let a = wordEl(r.startContainer);
  let b = wordEl(r.endContainer);
  // Selection edges can land between words (on spaces / segment headers): snap inward.
  const spans = Array.from(container.querySelectorAll<HTMLElement>("[data-i]")).filter((s) => r.intersectsNode(s));
  if (!spans.length) return null;
  if (!a || !r.intersectsNode(a)) a = spans[0];
  if (!b || !r.intersectsNode(b)) b = spans[spans.length - 1];
  const i = Number(a.dataset.i), j = Number(b.dataset.i);
  return [Math.min(i, j), Math.max(i, j)];
}

/** Select words [a, b] in the DOM (used when a waveform region is dragged). */
export function selectWordRange(spans: HTMLElement[], [a, b]: WordRange): void {
  const first = spans[a], last = spans[b];
  if (!first || !last) return;
  const r = document.createRange();
  r.setStartBefore(first);
  r.setEndAfter(last);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(r);
}

/** Binary search: index of the word being spoken at time t (last word starting at or before t). */
export function findWordAt(words: Word[], t: number): number {
  let lo = 0, hi = words.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid].start <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/** Time range -> word range (waveform region -> transcript selection). */
export function wordsInTime(words: Word[], start: number, end: number): WordRange | null {
  let a = findWordAt(words, start);
  if (a === -1 || words[a].end <= start) a += 1;   // first word overlapping the range
  const b = findWordAt(words, end);
  return a >= 0 && a < words.length && b >= a ? [a, b] : null;
}
