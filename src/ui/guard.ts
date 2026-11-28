// What asks before the page is left with work in it that would be lost: a page that holds something unsaved (the Files page's
// editor) says so while it does, and the shells ask before they move to another page or another chat. The browser's own prompt
// for closing or reloading the tab is the page's to ask for (`beforeunload`).

import type { Route } from "./app";

export interface LeaveGuard {
  /** Says what would be lost while `words` gives something; returns what takes it away. */
  hold(words: () => string | null): () => void;
  /** Whether the shell may move from `current` to `next`: a move within the same page of the same chat always may; one that would lose what is held is asked about. */
  allows(next: Route, current: Route): boolean;
}

/** The guard a shell holds; `ask` is the question put to the user (the browser's confirm), true to go on. */
export function createGuard(ask: (words: string) => boolean = (words) => (typeof confirm === "function" ? confirm(words) : true)): LeaveGuard {
  const held = new Set<() => string | null>();
  return {
    hold(words) {
      held.add(words);
      return () => void held.delete(words);
    },
    allows(next, current) {
      if (next.page === current.page && (next.chat ?? null) === (current.chat ?? null)) return true;
      const lost = [...held].flatMap((words) => words() ?? []);
      return lost.length === 0 || ask(`${lost.join(" ")} Leave anyway?`);
    },
  };
}
