// The story's facts (plan §5.4 "Facts", §8.1 "Covered"), given to the turn lane's facts registry the
// way the cast's are (`FactSource` in `src/turn/facts.ts`):
//   history.leaving.uncovered  messages the prompt holds now that the history window leaves out once
//                              the chat has grown by one exchange, and the record does not cover
//   history.unsummarized       messages already out of the prompt that have beats recorded and lie
//                              in no scene with its summary
// Each counts, and gives the first and last of what it counts as the chat numbers them (`range`:
// both as its own value, and each as `from` and `to`), so a rule's text can name the stretch. The
// window is the prompt's own (`historyWindow`, on the user's settings for the chat): a message the user
// hid is never counted toward its size and never leaves it. What lies before the first message the
// prompt holds (`promptStart`: the window's cut, or, where agents may read hidden messages, past the
// hidden ones after it) is out of the prompt. Code decides nothing with these: the rule that names
// one says what matters.

import type { FactDef, FactValue } from "../shared/host-contracts";
import type { Scope } from "rp-harness/contracts";
import type { Store } from "../store";
import { storyCoverage } from "./cover";
import { promptStart, windowStart, type WindowSettings, withRpeMarks } from "./window/index";

/** Every fixed value of the story's facts, each a setting with this default. */
export const STORY_FACT_DEFAULTS = Object.freeze({
  /** How many messages the chat is taken to grow by before the next turn's prompt: this turn's reply and the player's next message. */
  ahead: 2,
});

export type StoryFactSettings = { -readonly [K in keyof typeof STORY_FACT_DEFAULTS]: number };

const LEAVING = "history.leaving.uncovered";
const UNSUMMARIZED = "history.unsummarized";

/** The story's facts as the Rules page lists them. */
export const STORY_FACT_DEFS: readonly FactDef[] = [
  { name: LEAVING, counts: "Messages still in the prompt that leave it once the chat has grown by one exchange, and that the story record does not cover. Range: the first and last of them.", fields: ["range"] },
  { name: UNSUMMARIZED, counts: "Messages already left out of the prompt that have beats recorded and lie in no scene with its summary. Range: the first and last of them.", fields: ["range"] },
];

/** The story's facts, in the shape the turn lane's facts registry takes an area's (`FactSource`). */
export interface StoryFacts {
  area: "story";
  defs: readonly FactDef[];
  read(scope: Scope, names: readonly string[]): Promise<Record<string, FactValue>>;
}

export interface StoryFactsDeps {
  store: Store;
  /**
   * The chat's history window settings, as the prompt's window is cut by, whether agents may read the messages the user hid, and the
   * messages RPE hid in Lumiverse and holds as its own (none where not given), which agents read whatever that setting says.
   */
  history(scope: Scope): Promise<{ window: WindowSettings; hiddenReadable: boolean; rpeHidden?: ReadonlySet<string> }>;
  /** Settings over `STORY_FACT_DEFAULTS`. */
  settings?: Partial<StoryFactSettings>;
}

/** A count of messages by their places, with the first and last of them. */
function counted(places: readonly number[]): FactValue {
  const from = places[0];
  const to = places.at(-1);
  return from === undefined || to === undefined ? { count: 0 } : { count: places.length, fields: { range: { ".": [from, to], from, to } } };
}

/** `history.leaving.uncovered` and `history.unsummarized`, counted from the record on the scope's path and the window over the chat. */
export function storyFacts(deps: StoryFactsDeps): StoryFacts {
  const { ahead } = { ...STORY_FACT_DEFAULTS, ...(deps.settings ?? {}) };
  return {
    area: "story",
    defs: STORY_FACT_DEFS,
    async read(scope, names) {
      const user = deps.store.user(scope.user);
      // A chat RPE has not met yet has no messages on its path: every count is 0.
      const messages = user.chat(scope.chat) === null ? [] : user.path(scope.chat);
      const { covered, unsummarized } = messages.length === 0 ? { covered: new Set<string>(), unsummarized: new Set<string>() } : await deps.store.afar(() => storyCoverage({ store: deps.store, user: scope.user, chat: scope.chat, turn: scope.turn ?? null }));
      const { window, hiddenReadable, rpeHidden } = await deps.history(scope);
      const isCovered = (place: number): boolean => covered.has(messages[place]?.message ?? "");
      // The places the window counts: those the user did not hide. Where the prompt's history begins comes from `promptStart`.
      const places = messages.flatMap((m, i) => (m.hidden ? [] : [i]));
      const coveredAt = (n: number): boolean => isCovered(places[n] ?? messages.length);
      const { kept, held: edge } = promptStart(withRpeMarks(messages.map((m) => ({ id: m.message, hidden: m.hidden, user: m.user })), rpeHidden ?? new Set()), window, covered, hiddenReadable);
      const now = kept === 0 ? 0 : places.indexOf(kept);
      const out: Record<string, FactValue> = {};
      if (names.includes(LEAVING)) {
        const next = Math.min(places.length, windowStart(places.length + ahead, window, coveredAt));
        const leaving = places.slice(now, next).filter((place) => !isCovered(place));
        out[LEAVING] = counted(leaving);
      }
      if (names.includes(UNSUMMARIZED)) {
        const left: number[] = [];
        for (let i = 0; i < edge; i++) if (unsummarized.has(messages[i]?.message ?? "")) left.push(i);
        out[UNSUMMARIZED] = counted(left);
      }
      return out;
    },
  };
}
