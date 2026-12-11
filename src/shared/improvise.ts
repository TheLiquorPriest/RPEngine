// Shared types, shipped defaults, and choices for the six improvising boxes (`4.01.md` §7.1,
// `4.01-means.md` §3.9, `4.01-tasks.md` §4.2, task 4.67). Sandboxed-safe so server zones, `play`,
// `frontend`, and `ui` share one declaration without violating zone boundaries.

/** The six kinds of improvisation, in the order §4.2 declares them. */
export const IMPROVISE_KINDS = ["detail", "things", "past", "lore", "commitments", "facts"] as const;
export type ImproviseKind = (typeof IMPROVISE_KINDS)[number];

export const IMPROVISE_DETAIL_CHOICES = ["free", "marked", "asked"] as const;
export const IMPROVISE_THINGS_CHOICES = ["marked", "raised", "asked"] as const;
export const IMPROVISE_PAST_CHOICES = ["marked", "raised", "asked"] as const;
export const IMPROVISE_LORE_CHOICES = ["marked", "raised", "asked"] as const;
export const IMPROVISE_COMMITMENTS_CHOICES = ["marked", "raised", "asked"] as const;
export const IMPROVISE_FACTS_CHOICES = ["plausible", "looked up", "asked"] as const;

export type ImproviseDetailBox = (typeof IMPROVISE_DETAIL_CHOICES)[number];
export type ImproviseThingsBox = (typeof IMPROVISE_THINGS_CHOICES)[number];
export type ImprovisePastBox = (typeof IMPROVISE_PAST_CHOICES)[number];
export type ImproviseLoreBox = (typeof IMPROVISE_LORE_CHOICES)[number];
export type ImproviseCommitmentsBox = (typeof IMPROVISE_COMMITMENTS_CHOICES)[number];
export type ImproviseFactsBox = (typeof IMPROVISE_FACTS_CHOICES)[number];

export type ImproviseBox =
  | ImproviseDetailBox
  | ImproviseThingsBox
  | ImprovisePastBox
  | ImproviseLoreBox
  | ImproviseCommitmentsBox
  | ImproviseFactsBox;

/** The six improvising boxes in force for a chat (chat level over user global over shipped). */
export interface ImproviseBoxes {
  detail: ImproviseDetailBox;
  things: ImproviseThingsBox;
  past: ImprovisePastBox;
  lore: ImproviseLoreBox;
  commitments: ImproviseCommitmentsBox;
  facts: ImproviseFactsBox;
}

/** Shipped defaults for each `improvise.<kind>` setting (`4.01.md` §7.1, `4.01-tasks.md` §4.2). */
export const IMPROVISE_DEFAULTS: Readonly<ImproviseBoxes> = Object.freeze({
  detail: "free",
  things: "marked",
  past: "marked",
  lore: "raised",
  commitments: "raised",
  facts: "plausible",
});

/** Review status of one recorded improvised item across the chat chip and the Turn page. */
export type ImprovisedStatus = "open" | "accepted" | "mended" | "struck";

/** Player actions on an improvised item (chat chip and Turn page). */
export type ImprovisedAction = "accept" | "mend" | "strike";

/** One row in `improvise.set.boxes`, carrying its kind flag (`detail`, `things`, `past`, `lore`, `commitments`, or `facts`) and its value (`box`). */
export interface ImproviseSetRow {
  kind: ImproviseKind;
  box: ImproviseBox;
  detail?: true;
  things?: true;
  past?: true;
  lore?: true;
  commitments?: true;
  facts?: true;
}

/**
 * Returns one row for each `improvise.<kind>` box set away from its shipped default (`IMPROVISE_DEFAULTS`),
 * in canonical order, matching `guidance/.rules/improvising-bounds.md`.
 */
export function improviseSetRows(boxes: ImproviseBoxes): ImproviseSetRow[] {
  const out: ImproviseSetRow[] = [];
  for (const kind of IMPROVISE_KINDS) {
    const box = boxes[kind];
    if (box !== IMPROVISE_DEFAULTS[kind]) {
      out.push({ [kind]: true, kind, box } as ImproviseSetRow);
    }
  }
  return out;
}
