// The Assistant's `cast_desk` family: what the user does on the Cast page, for a user who asks the Assistant to do it or to check it. The
// reads are the cast of a chat (every character with what each holds) and one character's whole record, at the chat's newest turn or as it
// stood at one of its turns, and the perception record of a turn. The writes are the owner's own changes the page makes: an entry of a record
// struck or its strike taken back, a perception written, corrected or struck, a character's casting set or pinned, its base redrawn, a
// source bound, said again or taken away, and which of the world's people it is. Each calls the cast's own functions the page's routes call
// (`castOps`, `src/cast/routes.ts`), which the cast area gives once its routes are made, so each does what the page does, in the cast's own
// words of refusal. Private wording stays out of the next briefing. Words: `.tools/<tool>.md`,
// `.tools/cast_desk.md`, `.prompts/cast_desk-answers.md`.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { REACHES } from "../../cast/perceive";
import { BASE_PARTS, CASTINGS, SOURCE_KINDS } from "../../cast/record";
import type { CastOps } from "../../cast/routes";
import { CHARACTER_LISTS, type CastBaseAsk, type CastPerceptionAsk, type CastSourceAsk, type CharacterList } from "../../cast/shapes";
import { oneOf, type Reply, TEXT, TEXTS, WHOLE, YES_NO } from "../../iface/kit";
import { type AssistantCall, type AssistantFamily, isTalk, receipt } from "../kit";
import { pointedAnswer } from "../outline";
import { plain } from "../plain";
import { refusing } from "../refused";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** What the Cast page does, as functions (`castOps`), which the cast area gives once its routes are made. */
    cast: () => CastOps;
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

/** Runs a tool on the cast's functions; a refusal in the cast's words (a `RouteError`) is said to the model as the answer. */
async function casting(call: AssistantCall, work: (cast: CastOps, user: string, chat: string) => Promise<Reply>): Promise<Reply> {
  const cast = call.deps.services.cast?.();
  if (cast === undefined) return call.reply().line("not_given").fail();
  const chat = chatOf(call);
  return await refusing(call, () => work(cast, call.scope.user, chat));
}

/** A list of the record, by the name the page gives it. */
function listOf(value: JsonValue | undefined): CharacterList | undefined {
  const named = text(value);
  return CHARACTER_LISTS.find((each) => each === named);
}

/** What the Cast page's edit answered, as the answer of the tool: the cast's own notes (what it could not do or left) are said as they are. */
function edited(call: AssistantCall, chat: string, done: { changed: boolean; character: { id: string; name: string }; notes: string[] }, line: string): Reply {
  const reply = call.reply().line(done.changed ? line : "unchanged", { who: done.character.name, id: done.character.id }).data({ chat, changed: done.changed, character: plain(done.character), notes: done.notes });
  return done.changed ? receipt(reply, { changed: [`chat:${chat}:cast:${done.character.id}`], changes: [] }) : reply;
}

const REACH = oneOf(REACHES);

export const family: AssistantFamily = {
  name: "cast_desk",
  tools: [
    {
      name: "cast_read",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { who: TEXT, turn: TEXT, part: oneOf(CHARACTER_LISTS), skip: WHOLE, at: TEXT, offset: WHOLE },
      required: [],
      example: { who: "a-character-name", part: "memories" },
      async run(args, call) {
        return await casting(call, async (cast, user, chat) => {
          const who = text(args.who);
          const turn = text(args.turn);
          const asked = turn === "" ? undefined : turn;
          const list = who === "" ? await cast.list(user, chat, asked) : null;
          const part = listOf(args.part);
          const skip = whole(args.skip);
          const view = plain(list ?? (await cast.character(user, chat, who, { turn: asked, part, skip })));
          // What is longer than one answer holds is an outline to read further into, or its text read in pieces from `offset`.
          const lines = { whole: who === "" ? "cast_read" : "character_read", outline: "read_outline", piece: "read_piece", badPointer: "read_bad_pointer", nothingAt: "read_nothing_at" };
          return pointedAnswer(call.reply(), view, { at: text(args.at), offset: whole(args.offset), chars: call.settings.worldChars }, lines, { chat, who }, { chat, ...(who === "" ? {} : { who }), ...(turn === "" ? {} : { turn }) });
        });
      },
    },
    {
      name: "cast_perceptions",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { turn: TEXT, count: WHOLE },
      required: [],
      example: { count: 3 },
      async run(args, call) {
        return await casting(call, async (cast, user, chat) => {
          const turn = text(args.turn);
          const count = whole(args.count);
          const record = await cast.perceptions(user, chat, { turn: turn === "" ? undefined : turn, count });
          return call.reply().line("perceptions_read", { chat, n: record.turns.length, one: record.turns.length === 1 }).data({ chat, record: plain(record) });
        });
      },
    },
    {
      name: "cast_reword",
      tier: "write",
      at: "chat",
      properties: { who: TEXT, id: TEXT, rev: TEXT, text: TEXT },
      required: ["who", "id", "rev", "text"],
      example: { who: "c-7", id: "mem-42", rev: "3ca27804726f69504344ac0d52d5195d79ed9866fb0930785109176501c607bf", text: "I heard the ferry bell twice before the fog lifted." },
      async run(args, call) {
        if (call.company || !isTalk(call.scope) || call.agent.job !== undefined || call.agent.definition !== call.settings.agent || call.agent.plays !== undefined) return call.reply().line("not_given").fail();
        return await casting(call, async (cast, user, chat) => {
          const who = text(args.who);
          const id = text(args.id);
          if (!who || !id || !text(args.rev) || !text(args.text) || typeof args.rev !== "string" || typeof args.text !== "string") return call.reply().line("reword_needs_entry").fail();
          const done = await cast.reword(user, chat, who, { id, rev: args.rev, text: args.text }, { surface: "assistant", session: call.scope.session, callId: call.callId });
          const reply = call.reply().line(done.changed ? "reworded" : "reword_unchanged", { id, who }).data({ chat, id, who, changed: done.changed });
          return done.changed ? receipt(reply, { changed: [`chat:${chat}:cast:${who}`], changes: [] }) : reply;
        });
      },
    },
    {
      name: "cast_strike",
      tier: "write",
      at: "chat",
      properties: { who: TEXT, id: TEXT, struck: YES_NO, why: TEXT },
      required: ["who", "id"],
      example: { who: "a-character-name", id: "an-entry-id", why: "it did not happen" },
      async run(args, call) {
        return await casting(call, async (cast, user, chat) => {
          const who = text(args.who);
          const id = text(args.id);
          if (who === "" || id === "") return call.reply().line("strike_needs_entry").fail();
          const struck = args.struck !== false;
          const why = text(args.why);
          const done = await cast.strike(user, chat, who, { id, struck, ...(why === "" ? {} : { why }) });
          const reply = call.reply().line(done.changed ? (struck ? "struck" : "strike_taken_back") : "strike_unchanged", { id, who }).data({ chat, strike: plain(done) });
          return done.changed ? receipt(reply, { changed: [`chat:${chat}:cast`], changes: [] }) : reply;
        });
      },
    },
    {
      name: "cast_perception_write",
      tier: "write",
      at: "chat",
      properties: { who: TEXT, id: TEXT, turn: TEXT, reach: REACH, moment: TEXT, content: TEXT, missed: TEXT, knows: TEXTS, told_by: TEXT, reliability: TEXT, drop: YES_NO, why: TEXT },
      required: ["who"],
      example: { who: "a-character-name", turn: "a-turn-id", reach: "whole", content: "what they took from it", knows: ["what they now know"] },
      async run(args, call) {
        return await casting(call, async (cast, user, chat) => {
          const who = text(args.who);
          if (who === "") return call.reply().line("character_needed").fail();
          const body: CastPerceptionAsk = {};
          if (args.id !== undefined) body.id = text(args.id);
          for (const key of ["turn", "moment", "content", "missed", "told_by", "reliability", "why"] as const) {
            const given = text(args[key]);
            if (given !== "") body[key] = given;
          }
          const reach = text(args.reach);
          const reached = REACHES.find((each) => each === reach);
          if (reached !== undefined) body.reach = reached;
          if (Array.isArray(args.knows)) body.knows = args.knows.flatMap((each) => (typeof each === "string" ? [each] : []));
          if (typeof args.drop === "boolean") body.drop = args.drop;
          const done = await cast.perceive(user, chat, who, body);
          const reply = call.reply().line(done.id === null ? "perception_none" : "perception_written", { who, id: done.id ?? "" }).data({ chat, perception: plain(done) });
          return done.id === null ? reply : receipt(reply, { changed: [`chat:${chat}:cast:${who}`], changes: [] });
        });
      },
    },
    {
      name: "cast_pin",
      tier: "write",
      at: "chat",
      properties: { who: TEXT, as: oneOf(CASTINGS), pin: YES_NO, line: TEXT, unpin: YES_NO },
      required: ["who"],
      example: { who: "a-character-name", as: "principal", pin: true },
      async run(args, call) {
        return await casting(call, async (cast, user, chat) => {
          const who = text(args.who);
          if (who === "") return call.reply().line("character_needed").fail();
          const named = text(args.as);
          const as = CASTINGS.find((each) => each === named);
          const line = text(args.line);
          if (args.unpin === true && as !== undefined) return call.reply().line("pin_one_or_other").fail();
          if (args.unpin !== true && as === undefined) return call.reply().line("pin_needs_casting").fail();
          const done = await cast.casting(user, chat, who, as === undefined ? { as: null, pin: false } : { as, pin: args.pin === true, ...(line === "" ? {} : { line }) });
          return edited(call, chat, done, as === undefined ? "pin_taken_away" : args.pin === true ? "casting_pinned" : "casting_set");
        });
      },
    },
    {
      name: "cast_redraw",
      tier: "write",
      at: "chat",
      properties: { who: TEXT, ...Object.fromEntries(BASE_PARTS.map((part) => [part, TEXT])) },
      required: ["who"],
      example: { who: "a-character-name", inner_voice: "the new text of the document" },
      async run(args, call) {
        return await casting(call, async (cast, user, chat) => {
          const who = text(args.who);
          if (who === "") return call.reply().line("character_needed").fail();
          const body: CastBaseAsk = {};
          for (const part of BASE_PARTS) {
            // A document is the text as given, not trimmed: the page sends it whole.
            const given = args[part];
            if (typeof given === "string") body[part] = given;
          }
          const done = await cast.base(user, chat, who, body);
          return edited(call, chat, done, "base_redrawn");
        });
      },
    },
    {
      name: "cast_bind",
      tier: "write",
      at: "chat",
      properties: { who: TEXT, kind: oneOf(SOURCE_KINDS), ref: TEXT, defines: TEXT, drop: YES_NO },
      required: ["who", "kind", "ref"],
      example: { who: "a-character-name", kind: "card", ref: "a-card-id" },
      async run(args, call) {
        return await casting(call, async (cast, user, chat) => {
          const who = text(args.who);
          const named = text(args.kind);
          const kind = SOURCE_KINDS.find((each) => each === named);
          const ref = text(args.ref);
          if (who === "") return call.reply().line("character_needed").fail();
          if (kind === undefined || ref === "") return call.reply().line("bind_needs_source").fail();
          const body: CastSourceAsk = { kind, ref };
          const defines = text(args.defines);
          if (defines !== "") body.defines = defines;
          if (args.drop === true) body.drop = true;
          const done = await cast.sources(user, chat, who, body);
          return edited(call, chat, done, args.drop === true ? "source_taken_away" : "source_bound");
        });
      },
    },
    {
      name: "cast_name",
      tier: "write",
      at: "chat",
      properties: { who: TEXT, person: TEXT, clear: YES_NO },
      required: ["who"],
      example: { who: "a-character-name", person: "a-person-of-the-world" },
      async run(args, call) {
        return await casting(call, async (cast, user, chat) => {
          const who = text(args.who);
          const person = text(args.person);
          if (who === "") return call.reply().line("character_needed").fail();
          if (args.clear === true && person !== "") return call.reply().line("name_one_or_other").fail();
          if (args.clear !== true && person === "") return call.reply().line("name_needs_person").fail();
          const done = await cast.person(user, chat, who, { person: args.clear === true ? null : person });
          return edited(call, chat, done, args.clear === true ? "person_taken_away" : "person_named");
        });
      },
    },
  ],
};
