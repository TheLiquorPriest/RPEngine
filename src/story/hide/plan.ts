// Which old messages of a chat RPE hides in Lumiverse (plan 3.2.1 item 11): his setting `history.hide.by` says by what (off as shipped,
// so nothing is hidden by itself), and how much stays shown since the latest message, counted in messages (`history.hide.keep`) or in
// tokens of their text (`history.hide.keepTokens`, at the ratio every budget is counted at). Only the messages that are shown count; one
// hidden already, by him or by RPE, is passed over. Every message before that point is one to hide, unless: it is the chat's history
// anchor in Lumiverse or comes after it (hiding the anchor clears his mark, `bulkSetHidden`); the story record does not cover it while
// `history.hide.coveredOnly` is on (as shipped); or RPE hid it once and he showed it again himself (released), which RPE never hides again.
//
// The plan also reads RPE's own record against the path: a message RPE hid, as Lumiverse answered, that the path now shows he unhid
// himself (it is released, whatever Lumiverse's events said or failed to say); a row whose call had no answer is settled by the path
// (hidden: RPE's, landed; shown: never RPE's, its row goes and it is planned again); and one the path no longer holds is gone (its row
// goes). The cut never falls inside two of the player's messages Lumiverse joins. It works from the path, the record and the settings
// alone, never from what the messages say, and holds no state: the same input gives the same plan.

/** By what old messages are hidden: not at all, by a count of messages, or by the tokens of their text. */
export type HideBy = "off" | "messages" | "tokens";

export const HIDE_BY: readonly HideBy[] = ["off", "messages", "tokens"];

export interface HideSettings {
  by: HideBy;
  /** Messages kept shown since the latest, the latest among them (`by: "messages"`). A whole number, at least 1. */
  keep: number;
  /** Tokens of text kept shown since the latest message, the latest always among them (`by: "tokens"`). */
  keepTokens: number;
  /** Only messages the story record covers are hidden. */
  coveredOnly: boolean;
  /** Ids a call to Lumiverse (1 to 500). */
  batch: number;
  /** Milliseconds between two calls. */
  pauseMs: number;
}

/**
 * As shipped: off. Kept shown, 200 messages or 100,000 tokens since the latest; only covered ones. 100 ids a call with a second between
 * calls: Lumiverse tells each message it changed as one event carrying the whole message, all of a call's at once on every socket of his,
 * and closes a socket with more than 8 MiB unsent; at the roleplay messages measured (12 KB a message on average, swipes and all) 100 are
 * about 1.2 MB, well under it, and the second lets RPE's event socket and his own pages read them before the next call's come.
 */
export const HIDE_DEFAULTS: HideSettings = { by: "off", keep: 200, keepTokens: 100_000, coveredOnly: true, batch: 100, pauseMs: 1000 };

/** A message on the chat's path, oldest first, as the plan reads it: its id, whether Lumiverse holds it hidden, and whether it is the player's. */
export interface HidePathMessage {
  id: string;
  hidden: boolean;
  /** The player's: Lumiverse joins two of his messages next to each other (hidden ones between them skipped) into one in the prompt. */
  user?: boolean;
}

export interface HidePlanInput {
  /** The chat's path, oldest first. */
  path: readonly HidePathMessage[];
  settings: HideSettings;
  /** The chat's history anchor in Lumiverse (`context_history_anchor_message_id`); null where it has none. */
  anchor: string | null;
  /** The messages the story record covers. */
  covered: ReadonlySet<string>;
  /** The messages RPE hid and holds in its record, not released, that Lumiverse answered it hid. */
  held: ReadonlySet<string>;
  /** The messages RPE holds in its record, not released, whose call's answer never came (or RPE stopped before it asked). */
  unlanded?: ReadonlySet<string>;
  /** The messages RPE hid that he showed again himself. */
  released: ReadonlySet<string>;
  /** The tokens of the text of the message at a place on the path; asked only by tokens. */
  tokens?(place: number): number;
}

export interface HidePlan {
  /** The messages to hide, oldest first. */
  hide: string[];
  /** Messages RPE hid, as Lumiverse answered, that the path shows again: he unhid them himself, and RPE never hides them again. */
  release: string[];
  /** Unlanded rows whose message the path shows hidden: RPE's, now landed. */
  confirm: string[];
  /** Unlanded rows whose message the path shows: RPE never hid it (or its unhide landed), so the row goes and the message is planned again. */
  retry: string[];
  /** Messages RPE holds a row of that the path no longer holds: their rows go. */
  gone: string[];
  /** The place on the path before which messages are old enough to hide (the path's length where none is). */
  cut: number;
}

/**
 * The place on the path before which messages are old enough to hide: the oldest kept shown, by the settings; 0 where none is to hide.
 * A cut that falls inside two of the player's shown messages Lumiverse joins into one is moved back to the first of them, as the
 * window's is (R-202), so the prompt never holds half of a joined message.
 */
export function hideCut(path: readonly HidePathMessage[], settings: HideSettings, tokens?: (place: number) => number): number {
  if (settings.by === "off") return 0;
  const shown = path.flatMap((m, place) => (m.hidden ? [] : [place]));
  let first = -1;
  if (settings.by === "messages") {
    const keep = Math.max(1, Math.floor(settings.keep));
    if (shown.length > keep) first = shown.length - keep;
  } else {
    // By tokens: the latest is always kept; back from it, each message whose text still fits what is kept so far.
    let sum = 0;
    for (let i = shown.length - 1; i >= 0; i--) {
      sum += Math.max(0, tokens?.(shown[i]!) ?? 0);
      if (i < shown.length - 1 && sum > settings.keepTokens) {
        first = i + 1;
        break;
      }
    }
  }
  if (first <= 0) return 0;
  while (first > 0 && path[shown[first]!]?.user === true && path[shown[first - 1]!]?.user === true) first--;
  return shown[first] ?? 0;
}

export function hidePlan(input: HidePlanInput): HidePlan {
  const { path, settings, anchor, covered, held, released } = input;
  const unlanded = input.unlanded ?? new Set<string>();
  const on = new Set(path.map((m) => m.id));
  const release = path.flatMap((m) => (held.has(m.id) && !m.hidden ? [m.id] : []));
  const confirm = path.flatMap((m) => (unlanded.has(m.id) && m.hidden ? [m.id] : []));
  const retry = path.flatMap((m) => (unlanded.has(m.id) && !m.hidden ? [m.id] : []));
  const gone = [...held, ...unlanded].filter((id) => !on.has(id));
  const cut = hideCut(path, settings, input.tokens);
  // Never the anchor, nor anything after it.
  const anchorAt = anchor === null ? -1 : path.findIndex((m) => m.id === anchor);
  const before = anchorAt < 0 ? cut : Math.min(cut, anchorAt);
  // A retried message is shown and has no row once this plan is kept: it is planned as any other.
  const hide = path.slice(0, before).flatMap((m) => (m.hidden || held.has(m.id) || released.has(m.id) || (settings.coveredOnly && !covered.has(m.id)) ? [] : [m.id]));
  return { hide, release, confirm, retry, gone, cut };
}
