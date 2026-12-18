// The Assistant's `world_pages` family: what the user reads and does on the World page of a chat, for a user who asks the Assistant to do it or to
// check it: the history of one value by turn, what changed between two turns, what no longer applies at the chat's head, a level's typed systems,
// the chat's things (the list, a thing's page, the catalog the + Add offers), the GM's own reading of its things, and Tidy up (what does not add up,
// and Leave it, which writes the chat's leave list). Each calls the functions the page's routes call (`stateOps`, `worldOps`, `systemsAt`,
// `thingsOps`, `gmThingsOps`), so each does what the page does, in its own words of refusal. Everything is read as it stands, secrets included: the
// page shows them as they are. Words:
// `.tools/<tool>.md`, `.tools/world_pages.md`, `.prompts/world_pages-answers.md`.

import type { JsonValue } from "rp-harness/contracts";
import { systemsAt } from "../../iface/systems";
import type { Reply } from "../../iface/kit";
import { TEXT, TEXTS, WHOLE, YES_NO } from "../../iface/kit";
import type { GmThingsOps } from "../../play/gm-read";
import { thingsOps } from "../../play/things";
import { stateOps } from "../../turn/state-routes";
import { worldOps } from "../../turn/world-routes";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { pointedAnswer } from "../outline";
import { plain } from "../plain";
import { refusing } from "../refused";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** What GM → Things and Tidy up read, as functions (`gmThingsOps`), which the play area gives once its routes are made. */
    gmthings: () => GmThingsOps;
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

/** Runs a tool's work on the routes' own functions; a refusal in RPE's words (a `RouteError`) is said to the model as the answer. */
async function reading(call: AssistantCall, work: (user: string, chat: string) => Promise<Reply> | Reply): Promise<Reply> {
  const chat = chatOf(call);
  return await refusing(call, async () => await work(call.scope.user, chat));
}

/** A view read at a pointer, as one answer holds it, in the family's lines. */
function seen(call: AssistantCall, line: string, view: JsonValue, args: Record<string, JsonValue>, chat: string, base: Record<string, JsonValue> = {}): Reply {
  const lines = { whole: line, outline: "read_outline", piece: "read_piece", badPointer: "read_bad_pointer", nothingAt: "read_nothing_at" };
  return pointedAnswer(call.reply(), view, { at: text(args.at), offset: whole(args.offset), chars: call.settings.worldChars }, lines, { chat }, { chat, ...base });
}

export const family: AssistantFamily = {
  name: "world_pages",
  tools: [
    {
      name: "value_history",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { ref: TEXT, part: TEXT, turn: TEXT, limit: WHOLE, cursor: TEXT, at: TEXT, offset: WHOLE },
      required: ["ref", "part"],
      example: { ref: "entity:a-person-id", part: "a-field-name", limit: 20 },
      async run(args, call) {
        return await reading(call, async (user, chat) => {
          const level = text(args.ref);
          const part = text(args.part);
          if (level === "" || part === "") return call.reply().line("history_needs_value").fail();
          const turn = text(args.turn);
          const cursor = text(args.cursor);
          const page = plain(await stateOps(call.deps.turns()).history(user, chat, { at: level, part, turn: turn === "" ? undefined : turn, limit: whole(args.limit), cursor: cursor === "" ? undefined : cursor }));
          return seen(call, "history_read", page, args, chat, { level, part });
        });
      },
    },
    {
      name: "chat_between",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { from: TEXT, to: TEXT, at: TEXT, offset: WHOLE },
      required: ["from"],
      example: { from: "a-turn-id" },
      async run(args, call) {
        return await reading(call, async (user, chat) => {
          const from = text(args.from);
          if (from === "") return call.reply().line("between_needs_turn").fail();
          const to = text(args.to);
          const turns = call.deps.turns();
          const view = plain(await turns.store.afar(() => worldOps(turns).between(user, chat, { from, to: to === "" ? undefined : to })));
          return seen(call, "between_read", view, args, chat, { from, ...(to === "" ? {} : { to }) });
        });
      },
    },
    {
      name: "not_applied_read",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { at: TEXT, offset: WHOLE },
      required: [],
      example: {},
      async run(args, call) {
        return await reading(call, async (user, chat) => seen(call, "not_applied_read", plain(await stateOps(call.deps.turns()).notApplied(user, chat)), args, chat));
      },
    },
    {
      name: "level_systems",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { ref: TEXT, turn: TEXT, at: TEXT, offset: WHOLE },
      required: ["ref"],
      example: { ref: "world" },
      async run(args, call) {
        return await reading(call, async (user, chat) => {
          const level = text(args.ref);
          if (level === "") return call.reply().line("systems_needs_level").fail();
          const turn = text(args.turn);
          const store = call.deps.turns().store;
          const view = plain(await store.afar(() => systemsAt(store, user, chat, level, turn === "" ? null : turn)));
          return seen(call, "systems_read", view, args, chat, { level, ...(turn === "" ? {} : { turn }) });
        });
      },
    },
    {
      name: "things_browse",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { at: TEXT, offset: WHOLE },
      required: [],
      example: {},
      async run(args, call) {
        return await reading(call, async (user, chat) => seen(call, "things_read", await thingsOps(call.deps.turns().store).list(user, chat), args, chat));
      },
    },
    {
      name: "thing_page",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { thing: TEXT, at: TEXT, offset: WHOLE },
      required: ["thing"],
      example: { thing: "a-thing-id" },
      async run(args, call) {
        return await reading(call, async (user, chat) => {
          const thing = text(args.thing);
          if (thing === "") return call.reply().line("thing_needed").fail();
          return seen(call, "thing_read", await thingsOps(call.deps.turns().store).thing(user, chat, thing), args, chat, { thing });
        });
      },
    },
    {
      name: "things_catalog",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { at: TEXT, offset: WHOLE },
      required: [],
      example: {},
      async run(args, call) {
        return await reading(call, async (user, chat) => seen(call, "catalog_read", await thingsOps(call.deps.turns().store).types(user, chat), args, chat));
      },
    },
    {
      name: "gm_things_list",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { at: TEXT, offset: WHOLE },
      required: [],
      example: {},
      async run(args, call) {
        const things = call.deps.services.gmthings?.();
        if (things === undefined) return call.reply().line("not_given").fail();
        return await reading(call, async (user, chat) => seen(call, "gm_things_read", await things.list(user, chat), args, chat));
      },
    },
    {
      name: "gm_thing_page",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { thing: TEXT, at: TEXT, offset: WHOLE },
      required: ["thing"],
      example: { thing: "a-thing-id" },
      async run(args, call) {
        const things = call.deps.services.gmthings?.();
        if (things === undefined) return call.reply().line("not_given").fail();
        return await reading(call, async (user, chat) => {
          const thing = text(args.thing);
          if (thing === "") return call.reply().line("thing_needed").fail();
          return seen(call, "gm_thing_read", await things.thing(user, chat, thing), args, chat, { thing });
        });
      },
    },
    {
      name: "tidy_read",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { at: TEXT, offset: WHOLE },
      required: [],
      example: {},
      async run(args, call) {
        const things = call.deps.services.gmthings?.();
        if (things === undefined) return call.reply().line("not_given").fail();
        return await reading(call, async (user, chat) => seen(call, "tidy_read", await things.tidy(user, chat), args, chat));
      },
    },
    {
      name: "tidy_leave",
      tier: "write",
      at: "chat",
      properties: { key: TEXT, left: YES_NO },
      required: ["key"],
      example: { key: "a-finding-key" },
      async run(args, call) {
        const things = call.deps.services.gmthings?.();
        if (things === undefined) return call.reply().line("not_given").fail();
        return await reading(call, async (user, chat) => {
          const key = text(args.key);
          if (key === "") return call.reply().line("tidy_needs_key").fail();
          const left = args.left !== false;
          const run = await things.leave(user, chat, { key, left });
          return receipt(call.reply().line(left ? "tidy_left" : "tidy_brought_back", { key }).data({ chat, key, left, tidy: plain(run) }), { changed: [`chat:${chat}:things.tidyLeft`], changes: [] });
        });
      },
    },
    {
      name: "books_check",
      tier: "write",
      at: "chat",
      properties: { who: TEXTS, all: YES_NO },
      required: [],
      example: { all: true },
      async run(args, call) {
        return await reading(call, async (user, chat) => {
          const who = Array.isArray(args.who) ? args.who.filter((w): w is string => typeof w === "string" && w.trim() !== "").map((w) => w.trim()) : undefined;
          const all = args.all === true ? true : undefined;
          const started = await worldOps(call.deps.turns()).checkBooks(user, chat, { ...(who !== undefined ? { who } : {}), ...(all !== undefined ? { all } : {}) });
          return receipt(
            call.reply().data({ chat, job: plain(started.job), parties: started.parties, findings: plain(started.findings) }),
            { changed: [`job:${started.job.id}`], changes: [] },
          );
        });
      },
    },
    {
      name: "promise_deliver",
      tier: "write",
      at: "chat",
      properties: { name: TEXT, all: YES_NO },
      required: [],
      example: { name: "Kessel Tollhouse" },
      async run(args, call) {
        return await reading(call, async (user, chat) => {
          const name = text(args.name);
          const all = args.all === true ? true : undefined;
          const started = await worldOps(call.deps.turns()).deliverPromises(user, chat, {
            ...(name !== "" ? { name } : {}),
            ...(all !== undefined ? { all } : {}),
          });
          return receipt(
            call.reply().data({ chat, jobs: plain(started.jobs), promises: plain(started.promises) }),
            { changed: started.jobs.map((j) => `job:${j.id}`), changes: [] },
          );
        });
      },
    },
    {
      name: "place_build_further",
      tier: "write",
      at: "chat",
      properties: { place: TEXT },
      required: ["place"],
      example: { place: "The Common Room" },
      async run(args, call) {
        return await reading(call, async (user, chat) => {
          const place = text(args.place);
          if (place === "") return call.reply().line("refused", { why: "Name a place with `place`." }).fail();
          const started = await worldOps(call.deps.turns()).startBuildFurther(user, chat, { place });
          return receipt(
            call.reply().data({
              chat,
              held: started.held,
              heldForTurn: started.heldForTurn,
              job: started.job === null ? null : plain(started.job),
              place: plain(started.place),
            }),
            { changed: started.job !== null ? [`job:${started.job.id}`] : [`build-further:${started.place.ref}`], changes: [] },
          );
        });
      },
    },
  ],
};
