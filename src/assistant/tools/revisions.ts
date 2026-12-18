// The Assistant's `revisions` family (plan 3.2.2 build 4 §2.1.10, task 4.15): a past turn played again with a change he asked for, as
// the turn lane's revisions do it (`RevisionOps`, `src/turn/revise.ts`). turn_revise starts one with his words and answers at once,
// its run going on after; turn_revision_read lists the chat's revisions or reads one, with where it stands and what came of it;
// turn_revision_apply tries its swipe again where Lumiverse refused it or its text waits to be pasted; turn_revision_discard stops a
// running one or lets one that waits go. A revision's reply is added to his chat as a new swipe of the message, never in place of one;
// each refusal of `RevisionOps` is given back whole, in its own words. A family of a talk's, apart from the turn's `revise` (whose
// `revision_drop` the Author reaches), so a definition's `out_of_reach:` of this one leaves that in reach (plan §7 point 28).
// Words: `.tools/<tool>.md`, `.tools/revisions.md`, `.prompts/revisions-answers.md`.

import type { JsonValue } from "rp-harness/contracts";
import type { Reply } from "../../iface/kit";
import { TEXT, YES_NO } from "../../iface/kit";
import type { CorrectionPreview } from "../../turn/correction-preview";
import type { RevisionOps, RevisionShown } from "../../turn/revise";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { plain } from "../plain";

declare module "../../app/hooks" {
  interface AssistantServices {
    correctionPreview: () => CorrectionPreview | undefined;
    /** The revisions of past turns over the turn lane, which the turn area gives once it is mounted; throws before then. */
    revise: () => RevisionOps;
  }
}

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The chat a tool `at` a chat works on: the kit never runs one without a chat. */
function chatOf(call: AssistantCall): string {
  if (call.chat === null) throw new Error(`${call.tool} was run without a chat.`);
  return call.chat;
}

/** Runs a tool on the revisions' operations; where no area gives them, the family's line `not_given`. */
async function revising(call: AssistantCall, work: (ops: RevisionOps, user: string, chat: string) => Promise<Reply>): Promise<Reply> {
  const chat = chatOf(call);
  const ops = call.deps.services.revise?.();
  if (ops === undefined) return call.reply().line("not_given").fail();
  return await work(ops, call.scope.user, chat);
}

/** What the revision is named by, in the receipt of a tool that changed it. */
const refOf = (chat: string, revision: string): string => `chat:${chat}:revision:${revision}`;

/** A revision's answer: the line of where it stands, with its fields, and the revision whole as data. */
function shown(call: AssistantCall, chat: string, revision: RevisionShown, lead?: string): Reply {
  const fields = {
    revision: revision.id,
    revises: revision.revises,
    asked: revision.asked,
    message: revision.swipe?.message ?? "",
    swipe: revision.swipe === null ? 0 : revision.swipe.index + 1,
    notApplied: revision.notApplied.length,
    oneNotApplied: revision.notApplied.length === 1,
    told: revision.told.length,
    oneTold: revision.told.length === 1,
    error: revision.error ?? "",
  };
  const reply = call.reply();
  if (lead !== undefined) reply.line(lead, fields);
  return reply.line(`revision_${revision.status}`, fields).data({ chat, revision: plain(revision) });
}

/** A refusal of `RevisionOps`, whole in its own words, failed: nothing was done. */
function refused(call: AssistantCall, why: string): Reply {
  return call.reply().line("refused", { why }).fail();
}

export const family: AssistantFamily = {
  name: "revisions",
  tools: [
    {
      name: "correction_preview",
      tier: "read",
      replay: "safe",
      // Use the thread's chat only. Keep the original keys so the kit
      // cannot strip a supplied chat or level before this comparison.
      properties: { selected: YES_NO, ref: TEXT, rev: TEXT, cursor: TEXT },
      required: [],
      example: { ref: "hint-7", rev: "2" },
      async run(args, call, origin) {
        const fail = (code: string) => call.reply().line(code).refusedWith({ code }).fail();
        if (call.company || !call.scope.chat || !call.deps.services.correctionPreview) return fail("correction_unavailable");
        const { scope, agent, callId, signal } = call;
        try {
          const preview = call.deps.services.correctionPreview();
          if (!preview) return fail("correction_unavailable");
          const caller = { kind: "assistant" as const, scope, agent, callId, ...origin };
          if (Object.hasOwn(args, "selected")) {
            if (args.selected !== true || Object.keys(args).length !== 1) return fail("correction_invalid");
            const result = await preview.selected(caller, call.scope.chat, signal);
            if ("code" in result) return fail(result.code);
            const { edges, more, uncertain } = result;
            return call.reply().line("correction_selected", {
              n: edges.length, one: edges.length === 1, more, uncertain,
            }).data(plain(result), { pretty: false });
          }
          const { ref, rev, cursor } = args;
          if (typeof ref !== "string" || typeof rev !== "string" || (cursor !== undefined && typeof cursor !== "string")
            || Object.keys(args).some(key => !["ref", "rev", "cursor"].includes(key))) return fail("correction_invalid");
          const page = await preview.read(caller, call.scope.chat, { ref, rev, cursor }, signal);
          if ("code" in page) return fail(page.code);
          const { edges, uncertain } = page.items[0];
          return call.reply().line("correction_preview", {
            ref, rev, n: edges.length, one: edges.length === 1, more: page.next !== null, uncertain,
          }).data(plain(page), { pretty: false });
        } catch {
          signal.throwIfAborted();
          return fail("correction_unavailable");
        }
      },
    },
    {
      name: "turn_revise",
      tier: "write",
      at: "chat",
      properties: { turn: TEXT, change: TEXT },
      required: ["turn", "change"],
      example: { turn: "a-turn-id", change: "She refuses the offer instead of taking it." },
      async run(args, call) {
        return await revising(call, async (ops, user, chat) => {
          const turn = text(args.turn);
          const change = text(args.change);
          if (turn === "" || change === "") return call.reply().line("revise_needs_turn").fail();
          const begun = await ops.start(user, chat, { turn, asked: change });
          if ("refused" in begun) return refused(call, begun.refused);
          return receipt(shown(call, chat, begun, "revise_started"), { changed: [refOf(chat, begun.id)], changes: [] });
        });
      },
    },
    {
      name: "turn_revision_read",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { revision: TEXT },
      required: [],
      example: { revision: "a-revision-id" },
      async run(args, call) {
        return await revising(call, async (ops, user, chat) => {
          const id = text(args.revision);
          if (id === "") {
            const all = await ops.list(user, chat);
            if (all.length === 0) return call.reply().line("revisions_none", { chat });
            return call.reply().line("revisions_listed", { chat, n: all.length, one: all.length === 1 }).data({ chat, revisions: plain(all) });
          }
          const read = await ops.read(user, chat, id);
          return "refused" in read ? refused(call, read.refused) : shown(call, chat, read);
        });
      },
    },
    {
      name: "turn_revision_apply",
      tier: "write",
      at: "chat",
      properties: { revision: TEXT },
      required: ["revision"],
      example: { revision: "a-revision-id" },
      async run(args, call) {
        return await revising(call, async (ops, user, chat) => {
          const id = text(args.revision);
          if (id === "") return call.reply().line("revision_needed").fail();
          const done = await ops.apply(user, chat, id);
          if ("refused" in done) return refused(call, done.refused);
          const message = done.swipe?.message;
          return receipt(shown(call, chat, done), { changed: [refOf(chat, id), ...(message === undefined ? [] : [`chat:${chat}:message:${message}`])], changes: [] });
        });
      },
    },
    {
      name: "turn_revision_discard",
      tier: "write",
      at: "chat",
      asks: true,
      properties: { revision: TEXT },
      required: ["revision"],
      example: { revision: "a-revision-id" },
      async run(args, call) {
        return await revising(call, async (ops, user, chat) => {
          const id = text(args.revision);
          if (id === "") return call.reply().line("revision_needed").fail();
          const done = await ops.discard(user, chat, id);
          if ("refused" in done) return refused(call, done.refused);
          return receipt(shown(call, chat, done), { changed: [refOf(chat, id)], changes: [] });
        });
      },
    },
  ],
};
