// The company's views of what is new since the stretch a session goes on from, by their names (`company/since.ts` serves them). They are named
// here, in the cast's folder, because two zones need the one list and neither may import the other's: the company reads the cast, and the turn
// lane, which marks each as adding to what a session was handed before (`ContextBlock.adds`, `turn/events.ts`), may not read the company.

/** Each view's name, as a definition's `given:` names it, and the prompt part that lays it out. */
export const SINCE_VIEWS = {
  "world:since": "world-since",
  "story:since": "story-since",
  "turn:since": "turn-since",
  "chat:since": "chat-since",
} as const;
export type SinceView = keyof typeof SINCE_VIEWS;

export function isSinceView(ref: string): ref is SinceView {
  return Object.hasOwn(SINCE_VIEWS, ref);
}
