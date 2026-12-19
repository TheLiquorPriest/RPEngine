// The Assistant's `play` family: what the player does on the Play pages, for a user who asks the Assistant to do it or to check it
// (`src/play/routes.ts`): the chat's state view (the HUD, the scene, the panels, the palette), an action of the palette played as the next
// turn, the chips under the replies and an answer to one, a ✎ correction of the HUD or the clock, a timelapse, and how the chat's map
// shows. The tools call the routes' own service (`PlayService`) and the Settings page's own, so each does what the page does, as the user's
// own act. The Assistant never writes the story's reply and never speaks as the player in words of its own: an action put in the chat goes
// in as the line the page puts there (the action's own label), or as the words the user gave, and the Author writes what follows.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { OBJECT, oneOf, TEXT, WHOLE, YES_NO } from "../../iface/kit";
import type { Reply } from "../../iface/kit";
import type { PlayService, TapAnswer, TapAsk } from "../../play/service";
import { isRecord } from "../../shared/json";
import { getAt, parsePointer } from "../../shared/json-patch";
import { atOnceByDefault } from "../../shared/offstage";
import { JoinedTurnError } from "../../store";
import { steerOps } from "../../turn/rooms/controls";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { pointedAnswer, readOf } from "../outline";
import { plain } from "../plain";
import { refusing } from "../refused";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** The play panels' service (`PlayService`), which the play area gives once its routes are made. */
    play: () => PlayService;
  }
}

/** The HUD's own ✎ fixes, by the name the state view gives each. */
const HUD_FIXES = ["place", "weather", "cash", "scene"] as const;

/** Any value a field may take. */
const ANY: JsonObject = {};

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The chat a tool `at` a chat works on: the kit never runs one without a chat. */
function chatOf(call: AssistantCall): string {
  if (call.chat === null) throw new Error(`${call.tool} was run without a chat.`);
  return call.chat;
}

/**
 * Runs a tool on the play panels' service. The routes refuse in words (a `RouteError`: a turn the chat does not have), and a turn that was
 * joined to another is answered as the fact it is, with the turn it joined; those are said to the model as the answer. Any other throw is
 * a fault, which the kit answers and logs.
 */
async function playing(call: AssistantCall, work: (play: PlayService, user: string, chat: string) => Promise<Reply>): Promise<Reply> {
  const play = call.deps.services.play?.();
  if (play === undefined) return call.reply().line("not_given").fail();
  const chat = chatOf(call);
  try {
    return await refusing(call, () => work(play, call.scope.user, chat));
  } catch (error) {
    if (error instanceof JoinedTurnError) return call.reply().line("turn_joined", { turn: error.turn, joined: error.joined }).data({ turn: error.turn, joined: error.joined }).fail();
    throw error;
  }
}

/** What a tap came to, said: the page's own words of a refusal (nothing was changed), else the line the tool says it with. */
function refusedTap(call: AssistantCall, done: TapAnswer): Reply | null {
  return done.applied ? null : call.reply().line("tap_refused", { words: done.words }).data({ applied: false, words: done.words }).fail();
}

/** Where a panel's press is made, as the panels name it. */
const PRESS_FROM = ["palette", "map", "panel"] as const;

/** The lines a view of the play pages is read with. */
function readLines(line: string) {
  return { whole: line, outline: "read_outline", piece: "read_piece", badPointer: "read_bad_pointer", nothingAt: "read_nothing_at" };
}

function whole(value: JsonValue | undefined): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

export const family: AssistantFamily = {
  name: "player",
  tools: [
    {
      name: "play_state",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { turn: TEXT, at: TEXT, offset: WHOLE },
      required: [],
      example: { at: "/hud" },
      async run(args, call) {
        return await playing(call, async (play, user, chat) => {
          const turn = text(args.turn);
          const view = plain(await play.state(user, chat, turn === "" ? null : turn));
          let tokens: string[];
          try {
            tokens = parsePointer(text(args.at));
          } catch (error) {
            return call.reply().line("state_bad_pointer", { at: text(args.at), why: error instanceof Error ? error.message : String(error) }).fail();
          }
          const value = getAt(view, tokens);
          const at = text(args.at);
          if (value === undefined) return call.reply().line("state_nothing_at", { at }).fail();
          // What is longer than one answer holds is an outline to read further into, or its text read in pieces from `offset`.
          const offset = typeof args.offset === "number" && Number.isInteger(args.offset) ? args.offset : undefined;
          const reading = readOf(value, call.settings.worldChars, offset);
          const base = { chat, ...(turn === "" ? {} : { turn }), at };
          if (reading.kind === "whole") return call.reply().line("state_read", { chat, at }).data({ ...base, value: reading.value });
          if (reading.kind === "outline") return call.reply().line("state_outline", { at, size: reading.size }).data({ ...base, size: reading.size, outline: reading.outline });
          return call.reply().line("state_piece", { from: reading.from, to: reading.to, size: reading.size }).data({ ...base, size: reading.size, offset: reading.from, next: reading.next, text: reading.text });
        });
      },
    },
    {
      name: "play_chips",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        return await playing(call, async (play, user, chat) => {
          const view = await play.state(user, chat, null);
          const reply = call.reply();
          if (view.chips.length === 0 && view.keepReport.length === 0) return reply.line("chips_none");
          const waiting = view.chips.filter((c) => c.actions.length > 0).length;
          return reply.line("chips_listed", { n: view.chips.length, one: view.chips.length === 1, waiting, anyWaiting: waiting > 0 }).data({ chat, chips: plain(view.chips), keepReport: plain(view.keepReport) });
        });
      },
    },
    {
      name: "play_chip_answer",
      tier: "write",
      at: "chat",
      properties: { chip: TEXT, choice: TEXT, reason: TEXT },
      required: ["chip", "choice"],
      example: { chip: "approval:an-approval-id", choice: "go" },
      async run(args, call) {
        return await playing(call, async (play, user, chat) => {
          const chip = text(args.chip);
          const choice = text(args.choice);
          // A question a lane set to Confirm waits on is a chip whose id is the question's after `approval:`; Go ahead or No.
          if (chip.startsWith("approval:")) {
            if (choice !== "go" && choice !== "no") return call.reply().line("chip_choice_unknown", { chip, choice }).fail();
            const reason = text(args.reason);
            const turns = call.deps.turns();
            const id = chip.slice("approval:".length);
            const target = await turns.store.db.get<{ state: string }>(
              'SELECT state FROM approval WHERE "user"=$1 AND chat=$2 AND job IS NULL AND id=$3', [user,chat,id]);
            const done = target?.state === "waiting" ? await steerOps(turns).tool(user,call.signal,{
              kind:"approval", id, chat, answer:{ go: choice === "go", ...(choice === "no" && reason !== "" ? { reason } : {}) },
            }) : { answered:false, settled: !!target };
            if (!done.answered) return call.reply().line(done.settled ? "chip_settled" : "chip_unknown", { chip }).data({ chip, answered: false, state: done.settled ? "settled" : "unknown" }).fail();
            return receipt(call.reply().line(choice === "go" ? "chip_go" : "chip_no", { chip }).data({ chip, answered: true, choice }), { changed: [`chat:${chat}:chip:${chip}`], changes: [] });
          }
          // Any other chip is a recorded change of the user's own: the id its Undo gave, taken back.
          if (choice !== "undo") return call.reply().line("chip_choice_unknown", { chip, choice }).fail();
          const done = await play.undoEdit(user, chat, chip);
          if (!done.applied) return call.reply().line("undo_refused", { chip, words: done.words }).data({ chip, applied: false, words: done.words }).fail();
          return receipt(call.reply().line("undone", { chip }).data({ chip, applied: true, ...(done.words === "" ? {} : { words: done.words }) }), { changed: [`chat:${chat}:state`], changes: [] });
        });
      },
    },
    {
      name: "play_fix",
      tier: "write",
      at: "chat",
      properties: { fix: oneOf(HUD_FIXES), entity: TEXT, field: TEXT, value: ANY, time: TEXT, hint: TEXT, tell: YES_NO },
      required: [],
      example: { fix: "weather", value: "rain" },
      async run(args, call) {
        return await playing(call, async (play, user, chat) => {
          const time = text(args.time);
          const hint = text(args.hint);
          const named = text(args.fix);
          const entity = text(args.entity);
          const field = text(args.field);
          const hasValue = args.value !== undefined;
          const tell = typeof args.tell === "boolean" ? { tell: args.tell } : {};
          const only = [time !== "", hint !== "", named !== "" || entity !== "" || field !== "" || hasValue].filter(Boolean).length;
          if (only !== 1) return call.reply().line("fix_one_at_a_time").fail();
          let ask: TapAsk;
          if (time !== "") ask = { kind: "fix", fix: { time }, ...tell };
          else if (hint !== "") ask = { kind: "fix", fix: { hint }, ...tell };
          else {
            let target = { entity, field };
            if (named !== "") {
              if (entity !== "" || field !== "") return call.reply().line("fix_name_or_field").fail();
              const fix = HUD_FIXES.find((each) => each === named);
              if (fix === undefined) return call.reply().line("fix_unknown", { fix: named }).fail();
              const found = (await play.state(user, chat, null)).hud?.fixes[fix];
              if (found === undefined) return call.reply().line("fix_none_now", { fix }).fail();
              target = { entity: found.entity, field: found.field };
            }
            if (target.entity === "" || target.field === "") return call.reply().line("fix_needs_target").fail();
            if (!hasValue) return call.reply().line("fix_needs_value").fail();
            ask = { kind: "fix", fix: { entity: target.entity, field: target.field, value: args.value ?? null }, ...tell };
          }
          const done = await play.tap(user, chat, ask);
          const refused = refusedTap(call, done);
          if (refused !== null) return refused;
          // The user's own correction, kept as theirs with an Undo: play_chip_answer takes it back by the id this answers.
          return receipt(call.reply().line("fix_made", { undo: done.undo ?? "", hasUndo: done.undo !== null }).data({ chat, undo: done.undo, reports: done.reports, ...(done.words === "" ? {} : { words: done.words }) }), { changed: [`chat:${chat}:state`], changes: [] });
        });
      },
    },
    {
      name: "play_action",
      tier: "write",
      at: "chat",
      properties: { action: TEXT, params: OBJECT, words: TEXT, tell: YES_NO },
      required: ["action"],
      example: { action: "an-action-id", params: { target: "a-place-id" } },
      async run(args, call) {
        return await playing(call, async (play, user, chat) => {
          const action = text(args.action);
          const words = typeof args.words === "string" ? args.words.trim() : "";
          const params = isRecord(args.params) ? args.params : {};
          // An action that is bookkeeping, or a money or organization one sent with no words, is recorded at once, off screen: no message and no reply. Any other plays now, as the next turn.
          const now = !(atOnceByDefault(action) && words === "");
          const ask: TapAsk = { kind: "action", action, params, source: "palette", ...(words === "" ? {} : { text: words }), ...(now ? { now: true } : {}), ...(typeof args.tell === "boolean" ? { tell: args.tell } : {}) };
          const done = await play.tap(user, chat, ask);
          const refused = refusedTap(call, done);
          if (refused !== null) return refused;
          const asked = done.asked;
          if (asked !== undefined && "message" in asked) return receipt(call.reply().line("action_played", { action, message: asked.message }).data({ chat, action, message: asked.message, generation: asked.generation, request: asked.request }), { changed: [`chat:${chat}:message:${asked.message}`], changes: [] });
          if (asked !== undefined) return call.reply().line("action_held", { action }).data({ chat, action, held: asked.held !== null });
          return receipt(call.reply().line("action_recorded", { action, hasUndo: done.undo !== null, undo: done.undo ?? "" }).data({ chat, action, undo: done.undo, reports: done.reports, ...(done.words === "" ? {} : { words: done.words }) }), { changed: [`chat:${chat}:state`], changes: [] });
        });
      },
    },
    {
      name: "play_timelapse",
      tier: "write",
      at: "chat",
      properties: { target: OBJECT, overrides: OBJECT, words: TEXT },
      required: ["target"],
      example: { target: { type: "duration", minutes: 120 } },
      async run(args, call) {
        return await playing(call, async (play, user, chat) => {
          const target = args.target;
          if (!isRecord(target) || typeof target.type !== "string") return call.reply().line("timelapse_target_needed").fail();
          const offered = (await play.state(user, chat, null)).palette?.timelapse ?? null;
          if (offered === null) return call.reply().line("timelapse_none", { chat }).fail();
          if (offered.blocked !== null) return call.reply().line("timelapse_blocked", { chat, why: offered.blocked }).fail();
          const words = typeof args.words === "string" ? args.words.trim() : "";
          const params: JsonObject = { target, overrides: isRecord(args.overrides) ? args.overrides : {} };
          const done = await play.tap(user, chat, { kind: "action", action: offered.action, params, source: "palette", now: true, ...(words === "" ? {} : { text: words }) });
          const refused = refusedTap(call, done);
          if (refused !== null) return refused;
          const asked = done.asked;
          if (asked === undefined || !("message" in asked)) return call.reply().line("timelapse_not_played", { chat }).data({ chat }).fail();
          return receipt(call.reply().line("timelapse_played", { chat, message: asked.message }).data({ chat, target, message: asked.message, generation: asked.generation, request: asked.request }), { changed: [`chat:${chat}:message:${asked.message}`], changes: [] });
        });
      },
    },
    {
      name: "play_map_display",
      tier: "write",
      at: "chat",
      properties: { display: oneOf(["knowledge", "fog"]) },
      required: ["display"],
      example: { display: "fog" },
      async run(args, call) {
        const settings = call.deps.services.settings;
        if (settings === undefined) return call.reply().line("not_given").fail();
        const chat = chatOf(call);
        return await refusing(call, async () => {
          const display = text(args.display);
          if (display !== "knowledge" && display !== "fog") return call.reply().line("map_display_unknown", { display }).fail();
          // Presentation only, kept beside the chat as its own setting; nothing of the story or the chat's state changes.
          const before = (await settings.read(call.scope.user, chat)).settings.find((s) => s.key === "map.display")?.value ?? null;
          await settings.write(call.scope.user, { level: "chat", chat, key: "map.display", value: display });
          return receipt(call.reply().line("map_display_set", { chat, display }).data({ chat, display, before }), { changed: [`chat:${chat}:map.display`], changes: [] });
        });
      },
    },
    {
      name: "play_journal",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { at: TEXT, offset: WHOLE },
      required: [],
      example: {},
      async run(args, call) {
        return await playing(call, async (play, user, chat) => {
          const notes = plain(await play.journal(user, chat));
          return pointedAnswer(call.reply(), { chat, notes }, { at: text(args.at), offset: whole(args.offset), chars: call.settings.worldChars }, readLines("journal_read"), { chat }, { chat });
        });
      },
    },
    {
      name: "play_due",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { turn: TEXT, at: TEXT, offset: WHOLE },
      required: [],
      example: {},
      async run(args, call) {
        return await playing(call, async (play, user, chat) => {
          const turn = text(args.turn);
          const due = plain(await play.due(user, chat, turn === "" ? null : turn));
          return pointedAnswer(call.reply(), due, { at: text(args.at), offset: whole(args.offset), chars: call.settings.worldChars }, readLines("due_read"), { chat }, { chat, ...(turn === "" ? {} : { turn }) });
        });
      },
    },
    {
      name: "play_org",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { org: TEXT, at: TEXT, offset: WHOLE },
      required: ["org"],
      example: { org: "an-organization-id" },
      async run(args, call) {
        return await playing(call, async (play, user, chat) => {
          const org = text(args.org);
          if (org === "") return call.reply().line("org_needed").fail();
          const page = await play.orgPage(user, chat, org);
          if (page === null) return call.reply().line("org_none", { chat, org }).data({ chat, org, page: null });
          return pointedAnswer(call.reply(), plain(page), { at: text(args.at), offset: whole(args.offset), chars: call.settings.worldChars }, readLines("org_page"), { chat, org }, { chat, org });
        });
      },
    },
    {
      name: "play_thing_use",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { thing: TEXT },
      required: ["thing"],
      example: { thing: "a-thing-id" },
      async run(args, call) {
        return await playing(call, async (play, user, chat) => {
          const thing = text(args.thing);
          if (thing === "") return call.reply().line("thing_needed").fail();
          const use = await play.thingUse(user, chat, thing);
          return call.reply().line(use.length === 0 ? "thing_use_none" : "thing_use_read", { chat, thing, n: use.length, one: use.length === 1 }).data({ chat, thing, use: plain(use) });
        });
      },
    },
    {
      name: "play_hold",
      tier: "write",
      at: "chat",
      properties: { action: TEXT, params: OBJECT, from: oneOf(["palette", "map", "panel"]) },
      required: ["action"],
      example: { action: "an-action-id", params: { target: "a-place-id" } },
      async run(args, call) {
        return await playing(call, async (play, user, chat) => {
          const action = text(args.action);
          if (action === "") return call.reply().line("hold_needs_action").fail();
          const named = text(args.from);
          const from = PRESS_FROM.find((each) => each === named) ?? "palette";
          const done = await play.holdTap(user, chat, { action, values: isRecord(args.params) ? args.params : {}, from });
          const request = plain(done.request);
          return receipt(call.reply().line(done.request === null ? "hold_taken_back" : "hold_held", { action }).data({ chat, action, request }), { changed: [`chat:${chat}:requests`], changes: [] });
        });
      },
    },
  ],
};
