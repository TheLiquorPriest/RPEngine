// The Assistant's `turns` family: a chat's turns and what they cost, as the Turns and Usage pages read them (`src/turn/routes.ts`,
// `src/turn/usage-routes.ts`, `src/turn/review.ts`): the list of a chat's turns, one turn's record with its agents, calls, timings and
// folder, where one turn's tokens went, one change of a turn undone as the user's own, and the usage over a span of the user's calls by
// agent, purpose, part, chat and day. The tools call the routes' own functions (`turnOps`, `usageOps`, `reviewOps`), so a turn is read and
// a change undone exactly as the pages do it. Every figure is a count of tokens, weighed as the settings weigh them, never money.

import type { JsonValue } from "rp-harness/contracts";
import { TEXT, WHOLE } from "../../iface/kit";
import { JoinedTurnError } from "../../store";
import { reviewOps } from "../../turn/review";
import type { Reply } from "../../iface/kit";
import { shouldHideFigures, stripFigures } from "../figures";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { pointedAnswer } from "../outline";
import { plain } from "../plain";
import { refusing } from "../refused";
import type { TurnReads } from "../../turn/area";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** The turn and usage routes' own reads, which the turn area gives once its routes are made; throws before then. */
    turnReads: () => TurnReads;
  }
}

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function whole(value: JsonValue | undefined): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

/** The chat a tool `at` a chat works on: the kit never runs one without a chat. */
function chatOf(call: AssistantCall): string {
  if (call.chat === null) throw new Error(`${call.tool} was run without a chat.`);
  return call.chat;
}

/**
 * Runs a tool's work on the routes' own reads. They refuse in words (a `RouteError`: a turn the chat does not have), and a turn that was
 * joined to another is answered as the fact it is, with the turn it joined, as the routes answer it; those are said to the model as the
 * answer. Any other throw is a fault, which the kit answers and logs.
 */
async function reading(call: AssistantCall, work: (reads: TurnReads) => Promise<Reply>): Promise<Reply> {
  const reads = call.deps.services.turnReads?.();
  if (reads === undefined) return call.reply().line("not_given").fail();
  try {
    return await refusing(call, () => work(reads));
  } catch (error) {
    if (error instanceof JoinedTurnError) return call.reply().line("turn_joined", { turn: error.turn, joined: error.joined }).data({ turn: error.turn, joined: error.joined }).fail();
    throw error;
  }
}

export const family: AssistantFamily = {
  name: "turns",
  tools: [
    {
      name: "turns_list",
      family: "turn-reads",
      tier: "read",
      replay: "safe",
      right: "sessions.read",
      at: "chat",
      properties: { limit: WHOLE, before: TEXT },
      required: [],
      example: { limit: 10 },
      async run(args, call) {
        const chat = chatOf(call);
        return await reading(call, async (reads) => {
          const before = text(args.before);
          const page = await reads.turns.list(call.scope.user, chat, { limit: whole(args.limit), ...(before === "" ? {} : { before }) });
          const reply = call.reply();
          if (page.turns.length === 0) return reply.line("turns_none");
          const hide = await shouldHideFigures(call);
          const turnsData = hide ? stripFigures(plain(page.turns)) : plain(page.turns);
          return reply.line("turns_listed", { n: page.turns.length, one: page.turns.length === 1, more: page.more }).data({ chat, turns: turnsData, more: page.more });
        });
      },
    },
    {
      name: "turn_read",
      family: "turn-reads",
      tier: "read",
      replay: "safe",
      right: "sessions.read",
      at: "chat",
      properties: { turn: TEXT, run: TEXT, from: WHOLE },
      required: ["turn"],
      example: { turn: "a-turn-id" },
      async run(args, call) {
        const chat = chatOf(call);
        return await reading(call, async (reads) => {
          const user = call.scope.user;
          const id = text(args.turn);
          const run = text(args.run);
          const from = whole(args.from);
          const turn = await reads.turns.read(user, chat, id, run || undefined, from ?? 1, run || from !== undefined ? "selected" : "none");
          const files = await reads.turns.files(user, chat, id);
          const hide = await shouldHideFigures(call);
          if (call.company) {
            const ledger = await reads.turns.ledger(user, chat, id).catch(() => null);
            const turnData = hide ? stripFigures(plain(turn)) : plain(turn);
            const filesData = hide ? stripFigures(plain(files)) : plain(files);
            const ledgerData = ledger === null ? null : hide ? stripFigures(plain(ledger)) : plain(ledger);
            return call
              .reply()
              .line("turn_read", { turn: id, status: turn.status, runs: turn.runs.length, one: turn.runs.length === 1, files: files.files.length, oneFile: files.files.length === 1 })
              .data({ chat, turn: turnData, ...(ledgerData === null ? {} : { ledger: ledgerData }), files: filesData });
          }
          return call.reply().line("turn_read", { turn: id, status: turn.status, runs: turn.runs.length, one: turn.runs.length === 1, files: files.files.length, oneFile: files.files.length === 1 }).data({ chat, turn: plain(turn), files: plain(files) });
        });
      },
    },
    {
      name: "turn_usage",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { turn: TEXT },
      required: ["turn"],
      example: { turn: "a-turn-id" },
      async run(args, call) {
        const chat = chatOf(call);
        return await reading(call, async (reads) => {
          const id = text(args.turn);
          const used = await reads.usage.turn(call.scope.user, chat, id);
          return call.reply().line("turn_usage", { turn: id, agents: used.agents.length, one: used.agents.length === 1, calls: used.spent.calls, jobs: used.jobs.length, oneJob: used.jobs.length === 1 }).data({ chat, usage: plain(used) });
        });
      },
    },
    {
      name: "turn_change_undo",
      tier: "write",
      at: "chat",
      properties: { turn: TEXT, change: TEXT },
      required: ["turn", "change"],
      example: { turn: "a-turn-id", change: "42" },
      async run(args, call) {
        const chat = chatOf(call);
        return await reading(call, async () => {
          const id = text(args.turn);
          const change = text(args.change);
          const done = await reviewOps(call.deps.turns()).undoChange(call.scope.user, chat, id, change);
          const reply = call.reply().line("turn_change_undone", { turn: id, change, n: done.recorded.length, one: done.recorded.length === 1, left: done.left.length }).data({ chat, turn: id, change, recorded: done.recorded, left: plain(done.left), leftWords: done.leftWords });
          // The changes that reverse it are the user's own, recorded at the chat's head citing what they undo; the page has no Undo of an Undo.
          return receipt(reply, { changed: [`turn:${id}:change:${change}`], changes: [] });
        });
      },
    },
    {
      name: "usage_read",
      tier: "read",
      replay: "safe",
      properties: { chat: TEXT, turns: WHOLE, from: WHOLE, to: WHOLE, offset: { type: "number" } },
      required: [],
      example: { turns: 20 },
      async run(args, call) {
        return await reading(call, async (reads) => {
          const chat = text(args.chat);
          const offset = typeof args.offset === "number" ? args.offset : undefined;
          const used = await reads.usage.span(call.scope.user, { ...(chat === "" ? {} : { chat }), turns: whole(args.turns), from: whole(args.from), to: whole(args.to), offset });
          return call.reply().line("usage_read", { calls: used.total.calls, turns: used.turns ?? 0, ofTurns: used.turns !== null, chat, named: chat !== "" }).data({ usage: plain(used) });
        });
      },
    },
    {
      name: "turn_file_read",
      family: "turn-reads",
      tier: "read",
      replay: "safe",
      right: "sessions.read",
      at: "chat",
      properties: { turn: TEXT, path: TEXT, offset: WHOLE },
      required: ["turn", "path"],
      example: { turn: "a-turn-id", path: "an-agent/notes.md" },
      async run(args, call) {
        const chat = chatOf(call);
        return await reading(call, async (reads) => {
          const id = text(args.turn);
          const path = text(args.path);
          if (id === "" || path === "") return call.reply().line("turn_file_needs_path").fail();
          const file = await reads.turns.file(call.scope.user, chat, id, path);
          const hide = await shouldHideFigures(call);
          let fileText = file.text;
          if (hide && file.name.endsWith(".json")) {
            try {
              const parsed = JSON.parse(file.text) as JsonValue;
              fileText = JSON.stringify(stripFigures(parsed), null, 2);
            } catch {
              // Non-JSON text stays as written.
            }
          }
          // A file longer than one answer holds is read in pieces from `offset`, as the page's own text would be paged.
          const chars = call.settings.worldChars;
          const from = Math.max(0, whole(args.offset) ?? 0);
          const piece = fileText.slice(from, from + chars);
          const to = from + piece.length;
          const more = to < fileText.length;
          const base = { chat, turn: id, name: file.name, size: fileText.length };
          if (from === 0 && !more) return call.reply().line("turn_file_read", { turn: id, name: file.name }).data({ ...base, text: fileText });
          return call.reply().line("turn_file_piece", { turn: id, name: file.name, from, to, size: fileText.length, more }).data({ ...base, offset: from, next: more ? to : null, text: piece });
        });
      },
    },
    {
      name: "turn_request_read",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { turn: TEXT, path: TEXT, at: TEXT, offset: WHOLE },
      required: ["turn", "path"],
      example: { turn: "a-turn-id", path: "requests/call-1.json" },
      async run(args, call) {
        const chat = chatOf(call);
        return await reading(call, async (reads) => {
          const id = text(args.turn);
          const path = text(args.path);
          if (id === "" || path === "") return call.reply().line("turn_file_needs_path").fail();
          const rebuilt = plain(await reads.turns.request(call.scope.user, chat, id, path));
          const lines = { whole: "turn_request_read", outline: "read_outline", piece: "read_piece", badPointer: "read_bad_pointer", nothingAt: "read_nothing_at" };
          return pointedAnswer(call.reply(), rebuilt, { at: text(args.at), offset: whole(args.offset), chars: call.settings.worldChars }, lines, { chat, turn: id, path }, { chat, turn: id, path });
        });
      },
    },
    {
      name: "usage_read_in",
      tier: "write",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        return await reading(call, async (reads) => {
          const done = await reads.usage.readIn(call.scope.user);
          return receipt(call.reply().line("usage_read_in", { turns: done.turns, jobs: done.jobs, calls: done.calls, unread: done.unread, anyUnread: done.unread > 0, withoutParts: done.withoutParts, anyWithoutParts: done.withoutParts > 0 }).data({ read: plain(done) }), { changed: ["usage"], changes: [] });
        });
      },
    },
  ],
};
