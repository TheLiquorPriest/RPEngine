// The Assistant's `prompt_map` family: the Prompt page's two doings that change or read what RPE keeps of a chat's prompt
// (`src/turn/prompt-routes.ts`): the user's five edits to the prompt map as found in a turn's prompt (rename a marker, merge slices under
// one, split one where given words begin, correct a line, change a kind), kept as the user's own for every chat on the preset, and each
// turn's prompt notices and front, newest first. The tools call the page's own functions (`promptOps`), so an edit is made, and refused in
// RPH's words, exactly as the page does it. The map itself is read with the `prompt` tool every agent has.

import type { JsonValue } from "rp-harness/contracts";
import type { PromptMapEdit, SliceKind } from "../../app/host-contracts";
import { oneOf, TEXT, TEXTS, WHOLE } from "../../iface/kit";
import { promptOps } from "../../turn/prompt-routes";
import { JoinedTurnError } from "../../store";
import type { Reply } from "../../iface/kit";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { plain } from "../plain";
import { refusing } from "../refused";

/** A slice's kinds, from the prompt map's fixed list; typed so that a kind left out of it does not compile. */
const KINDS: readonly SliceKind[] = ["instructions", "style", "character", "persona", "world", "note", "lore", "history", "other"];

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function whole(value: JsonValue | undefined): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

function texts(value: JsonValue | undefined): string[] {
  return Array.isArray(value) ? value.flatMap((each) => (typeof each === "string" && each.trim() !== "" ? [each.trim()] : [])) : [];
}

/** The chat a tool `at` a chat works on: the kit never runs one without a chat. */
function chatOf(call: AssistantCall): string {
  if (call.chat === null) throw new Error(`${call.tool} was run without a chat.`);
  return call.chat;
}

/** The edit the arguments make, as the page's body takes it; null where a kind of edit lacks what it takes. */
function editOf(args: Readonly<Record<string, JsonValue>>): PromptMapEdit | null {
  const marker = text(args.marker);
  const to = text(args.to);
  const markers = texts(args.markers);
  const as = text(args.as);
  // `at` and `second` are words of the prompt, kept as they are given: the words a slice is split at begin where they are written.
  const at = typeof args.at === "string" ? args.at : "";
  const second = text(args.second);
  const line = text(args.line);
  switch (text(args.edit)) {
    case "rename":
      return marker !== "" && to !== "" ? { edit: "rename", marker, to } : null;
    case "merge":
      return markers.length > 0 && as !== "" ? { edit: "merge", markers, as } : null;
    case "split":
      return marker !== "" && at.trim() !== "" && second !== "" ? { edit: "split", marker, at, second } : null;
    case "line":
      return marker !== "" && line !== "" ? { edit: "line", marker, line } : null;
    case "kind": {
      const kind = KINDS.find((each) => each === to);
      return marker !== "" && kind !== undefined ? { edit: "kind", marker, to: kind } : null;
    }
    default:
      return null;
  }
}

/**
 * Runs a tool's work on the page's own functions. They refuse in words (a `RouteError`: RPE keeps no prompt for the turn, a turn the chat
 * does not have, or RPH's own refusal of an edit), and a turn that was joined to another is answered as the fact it is, with the turn it
 * joined; those are said to the model as the answer. Any other throw is a fault, which the kit answers and logs.
 */
async function acting(call: AssistantCall, work: () => Promise<Reply>): Promise<Reply> {
  try {
    return await refusing(call, work);
  } catch (error) {
    if (error instanceof JoinedTurnError) return call.reply().line("turn_joined", { turn: error.turn, joined: error.joined }).data({ turn: error.turn, joined: error.joined }).fail();
    throw error;
  }
}

export const family: AssistantFamily = {
  name: "prompt_map",
  tools: [
    {
      name: "prompt_map_edit",
      tier: "write",
      at: "chat",
      properties: { edit: oneOf(["rename", "merge", "split", "line", "kind"]), marker: TEXT, to: TEXT, markers: TEXTS, as: TEXT, at: TEXT, second: TEXT, line: TEXT, turn: TEXT },
      required: ["edit"],
      example: { edit: "rename", marker: "preset.main", to: "preset.narration" },
      async run(args, call) {
        const chat = chatOf(call);
        const made = editOf(args);
        if (made === null) return call.reply().line("edit_unfinished").fail();
        return await acting(call, async () => {
          const turn = text(args.turn);
          const map = await promptOps(call.deps.turns()).edit(call.scope.user, chat, turn === "" ? undefined : turn, made);
          // The map is the preset's, kept as the user's for every chat on it; the page has no Undo of an edit, which is made back by another.
          return receipt(call.reply().line("prompt_map_edited", { edit: made.edit, preset: map.preset?.name ?? "" }).data({ chat, map: plain(map) }), { changed: [`prompt_map:${map.preset?.id ?? chat}`], changes: [] });
        });
      },
    },
    {
      name: "prompt_map_history",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { limit: WHOLE, after: TEXT },
      required: [],
      example: { limit: 10 },
      async run(args, call) {
        const chat = chatOf(call);
        return await acting(call, async () => {
          const ops = promptOps(call.deps.turns());
          const sizes = await ops.sizes(call.scope.user, chat);
          const after = text(args.after);
          const page = await ops.history(call.scope.user, chat, { limit: Math.min(whole(args.limit) ?? sizes.default, sizes.most), ...(after === "" ? {} : { after }) });
          const reply = call.reply();
          if (page.items.length === 0) return reply.line("prompt_map_history_none");
          return reply.line("prompt_map_history", { n: page.items.length, one: page.items.length === 1, more: page.next !== null }).data({ chat, history: plain(page) });
        });
      },
    },
  ],
};
