// A pattern tested on the lines of one file's text (plan §4.1, §5.1): the grep of the agents' files. A pattern may
// take time that grows with the cube of the text it is tested on, so on the main thread line matching routes through RPH's
// `runPattern` (`rp-harness/helpers`) which runs the regex in a worker bounded by time and terminates it past
// the timeout. When already running on a pool worker thread (`!Bun.isMainThread`), the pool itself terminates the worker
// on timeout, so matching executes the compiled `RegExp` directly without nested per-line worker round-trips.

import { runPattern } from "rp-harness/helpers";

export interface GrepAsk {
  text: string;
  /** The pattern's source and flags, as `RegExp` takes them. */
  source: string;
  flags: string;
  /** A line is tested, and a hit's text is cut, at this many UTF-16 code units. */
  lineChars: number;
  /** The most hits wanted of this file. */
  most: number;
  /** Run where it is called, not on a thread: a `performance.now()` after which no further line is tested. */
  until?: number;
}

export interface GrepLines {
  hits: { line: number; text: string; cut: boolean }[];
  /** It stopped for time before the last line. */
  late: boolean;
}

/** The lines of `text` that the pattern finds, at most `most`, each as far as `lineChars` and with its number from 1. */
export function grepLines(ask: GrepAsk): GrepLines {
  const pattern = new RegExp(ask.source, ask.flags);
  const lines = ask.text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const hits: GrepLines["hits"] = [];
  const onWorker = !Bun.isMainThread;
  for (const [i, whole] of lines.entries()) {
    if (hits.length >= ask.most) break;
    const text = whole.slice(0, ask.lineChars);
    if (onWorker) {
      if (ask.until !== undefined && performance.now() >= ask.until) return { hits, late: true };
      pattern.lastIndex = 0;
      if (pattern.exec(text) !== null) hits.push({ line: i + 1, text, cut: whole.length > ask.lineChars });
      continue;
    }
    let ms = Number.POSITIVE_INFINITY;
    if (ask.until !== undefined) {
      const left = ask.until - performance.now();
      if (left <= 0) return { hits, late: true };
      ms = Math.max(1, Math.ceil(left));
    }
    const run = runPattern(pattern, text, ms);
    if ("timedOut" in run) return { hits, late: true };
    if (run.match !== null) hits.push({ line: i + 1, text, cut: whole.length > ask.lineChars });
  }
  return { hits, late: false };
}
