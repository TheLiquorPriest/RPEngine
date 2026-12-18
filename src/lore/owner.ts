// His lore's proposals and the writes RPE made to it, as functions (plan §9.5, §14): the queue of what agents drafted, approving one with his
// edits or rejecting it, the record of writes, and putting an entry back. The Lore page's routes (`proposal-routes.ts`) and the Assistant's
// `lore_owner` tools both call these, so a refusal is worded once. A refusal is a `RouteError` with its status and words; nothing here
// is an agent's: an agent drafts through RPH's `suggest` and never decides one.

import { RouteError } from "../app";
import type { ApprovalEdit, ApprovalOutcome, LoreProposals, LoreProposalView, LoreWriteView, PutBackOutcome, Refusal } from "./proposals";

/** Why a write was not made, in words the Lore page shows. */
export function refusedWords(why: Refusal): string {
  if (why === "missing") return "The entry is not there any more, so nothing was written.";
  if (why === "draft") return "You have a draft of this world you have not committed: commit or discard it in Build first, so nothing of it is committed with this write.";
  return "The entry changed after the draft was made, so nothing was written.";
}

function problemWords(problem: Exclude<ApprovalOutcome, { written: unknown } | { refused: unknown }>["problem"] | Exclude<PutBackOutcome, { written: unknown } | { refused: unknown }>["problem"]): { code: number; words: string } {
  switch (problem) {
    case "not_open":
      return { code: 409, words: "That proposal was decided already." };
    case "no_book":
      return { code: 400, words: "A new entry needs the book it goes in: name it as `book`." };
    case "no_world_writes":
      return { code: 503, words: "RPE has no way to write to your worlds yet, so an entry of one cannot be written." };
    case "no_write":
      return { code: 404, words: "There is no such write." };
    case "put_back_already":
      return { code: 409, words: "That write was put back already." };
    case "not_undoable":
      return { code: 409, words: "That write cannot be put back." };
  }
}

/** A whole number from a path's or an argument's text; a 404 for any other. */
export function numberOf(text: string, what: string): number {
  if (!/^\d+$/.test(text)) throw new RouteError(404, `There is no ${what} ${text}.`);
  return Number(text);
}

/** The write an outcome made; a refusal is a `RouteError` in the Lore page's words. */
function written(outcome: { written: LoreWriteView } | { refused: Refusal } | { problem: Parameters<typeof problemWords>[0] }): LoreWriteView {
  if ("written" in outcome) return outcome.written;
  if ("refused" in outcome) throw new RouteError(409, refusedWords(outcome.refused));
  const said = problemWords(outcome.problem);
  throw new RouteError(said.code, said.words);
}

export function proposalOwner(proposals: LoreProposals) {
  const after = (text: string | undefined): number | undefined => (text === undefined ? undefined : numberOf(text, "page"));
  return {
    /** The page sizes: how many a page holds when none is asked for, and the most a page may be asked to hold. */
    sizes: () => ({ default: proposals.settings.page, most: proposals.settings.page * 10 }),

    /** The proposals his agents drafted, newest first, a page at a time (every chat's when none is named, only those in a state when one is). */
    list(user: string, ask: { chat?: string; status?: LoreProposalView["status"]; after?: string; limit?: number }): Promise<{ items: LoreProposalView[]; next: string | null }> {
      const from = after(ask.after);
      return proposals.proposals(user, { ...(ask.chat === undefined ? {} : { chat: ask.chat }), ...(ask.status === undefined ? {} : { status: ask.status }), ...(from === undefined ? {} : { after: from }), ...(ask.limit === undefined ? {} : { limit: ask.limit }) });
    },

    /** Approves an open proposal, with his edits if he sends any: one write, to his Lumiverse book as him or to his world as its next revision; the proposal as it now stands, and the write. */
    async approve(user: string, id: string, edit: { text?: string; title?: string; keys?: string[]; book?: string }): Promise<{ proposal: LoreProposalView; write: LoreWriteView }> {
      const number = numberOf(id, "proposal");
      const outcome = await proposals.approve(user, number, { ...(edit.text === undefined ? {} : { text: edit.text }), ...(edit.title === undefined ? {} : { title: edit.title }), ...(edit.keys === undefined ? {} : { keys: edit.keys }), ...(edit.book === undefined ? {} : { book: edit.book }) } satisfies ApprovalEdit);
      const write = written(outcome);
      const proposal = await proposals.one(user, number);
      if (proposal === null) throw new Error(`The proposal ${number} was approved and cannot be read back.`);
      return { proposal, write };
    },

    /** Rejects an open proposal: nothing is written; the proposal as it now stands. */
    async reject(user: string, id: string): Promise<{ proposal: LoreProposalView }> {
      const number = numberOf(id, "proposal");
      const proposal = await proposals.reject(user, number);
      if (proposal === null) throw new RouteError(404, `There is no proposal ${number}.`);
      return { proposal };
    },

    /** Every write RPE made to his lore, newest first, a page at a time. */
    writes(user: string, ask: { after?: string; limit?: number }): Promise<{ items: LoreWriteView[]; next: string | null }> {
      const from = after(ask.after);
      return proposals.writesMade(user, { ...(from === undefined ? {} : { after: from }), ...(ask.limit === undefined ? {} : { limit: ask.limit }) });
    },

    /** Puts an entry back as it was before one of RPE's writes, under the same check as a write. */
    async putBack(user: string, id: string): Promise<{ write: LoreWriteView; of: LoreWriteView }> {
      const number = numberOf(id, "write");
      const write = written(await proposals.putBack(user, number));
      const of = write.of === null ? null : await proposals.writeOne(user, write.of);
      if (of === null) throw new Error(`The write ${number} was put back and cannot be read back.`);
      return { write, of };
    },
  };
}

/** His lore's proposals and writes as functions, for a route or a tool to call. */
export type LoreProposalOwner = ReturnType<typeof proposalOwner>;
