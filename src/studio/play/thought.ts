// UX §5.2. Keep source offsets for speaker colour and suppress incomplete streaming delimiters.
export function thoughtRuns(text: string) {
  const runs: { start: number; end: number; thought: boolean }[] = [];
  let start = 0, thought = false;
  for (const match of text.matchAll(/\[\[(\/?thought)(?::[^\]\n]*)?(?:\]\]|\]?$)/gi)) {
    if (match.index > start) runs.push({ start, end: match.index, thought });
    thought = match[1][0] !== "/";
    start = match.index + match[0].length;
  }
  const tail = text.lastIndexOf("[");
  const end = tail >= start && ["[[thought:", "[[/thought]]"].some(tag => tag.startsWith(text.slice(tail - 1).toLowerCase()))
    ? Math.max(start, tail - 1) : text.length;
  if (end > start) runs.push({ start, end, thought });
  return runs;
}
export function plainProse(text: string) {
  return thoughtRuns(text).map(r => text.slice(r.start, r.end)).join("");
}
