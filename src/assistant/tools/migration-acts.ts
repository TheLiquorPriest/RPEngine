// The Assistant's `migration_acts` family: the Migration page, which `migration_read` reads (the summary, a report's rows, chats, differences, things, text and
// file, a chat's failure and its carried turns, and going back as it stands), and what the user presses there: one of his attached files switched on, a
// connection of RPE's picked for the work one of his own agents does, the answer (keep or discard) to a chat today's build left paused, a rehearsal over
// today's data (read-only), and the removal of an engine book of the previous build from Lumiverse. Each calls the functions the page's routes call
// (`migrationActs`, `goingBackActs`), which the migrate and going-back areas give once their routes are made, so each does what the page does, in the same
// words of refusal. What the page's removal does is final, and the user said on the page that he will not go back before it is offered: the tool's text
// says he is asked first and RPE's refusal where he has not. Words: `.tools/<tool>.md`, `.tools/migration_acts.md`, `.prompts/migration_acts-answers.md`.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { oneOf, TEXT, WHOLE } from "../../iface/kit";
import type { GoingBackActs } from "../../migrate/engine-book";
import type { MigrationActs, MigrationReads } from "../../migrate/routes";
import { isRecord } from "../../shared/json";
import { JoinedTurnError } from "../../store";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { pointedAnswer } from "../outline";
import { plain } from "../plain";
import { refusing } from "../refused";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** What the Migration page's presses do (`migrationActs`), which the migrate area gives once its routes are made. */
    migrationActs: () => MigrationActs;
    /** What the Migration page reads (`migrationReads`), which the migrate area gives once its routes are made. */
    migrationReads: () => MigrationReads;
    /** What the page's going back reads and its removal of an engine book does (`goingBackActs`), which the going-back area gives once its routes are made. */
    engineBookActs: () => GoingBackActs;
  }
}

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Runs a press on a service an area gives; a refusal in RPE's words (a `RouteError`) is said to the model as the answer. */
async function pressing<S>(call: AssistantCall, service: S | undefined, work: (service: S, user: string) => Promise<ReturnType<AssistantCall["reply"]>>): Promise<ReturnType<AssistantCall["reply"]>> {
  if (service === undefined) return call.reply().line("not_given").fail();
  return await refusing(call, () => work(service, call.scope.user));
}

function whole(value: JsonValue | undefined): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

/** What the Migration page reads, by name: the one answer each read gives, and what it needs of the call. */
const READS = ["summary", "going_back", "rows", "chats", "chat", "differences", "items", "text", "file", "failure", "carried", "carried_turn"] as const;

/** A view read at a pointer, as one answer holds it, in the family's lines. */
function seen(call: AssistantCall, view: JsonValue, args: JsonObject, base: JsonObject) {
  const lines = { whole: "migration_read", outline: "read_outline", piece: "read_piece", badPointer: "read_bad_pointer", nothingAt: "read_nothing_at" };
  return pointedAnswer(call.reply(), view, { at: text(args.at), offset: whole(args.offset), chars: call.settings.worldChars }, lines, base, base);
}

export const family: AssistantFamily = {
  name: "migration_acts",
  tools: [
    {
      name: "migration_read",
      tier: "read",
      replay: "safe",
      properties: { what: oneOf(READS), report: oneOf(["run", "rehearsal"]), chat: TEXT, turn: TEXT, row: TEXT, q: TEXT, after: TEXT, limit: WHOLE, from: WHOLE, at: TEXT, offset: WHOLE },
      required: ["what"],
      example: { what: "summary" },
      async run(args, call) {
        const reads = call.deps.services.migrationReads?.();
        const going = call.deps.services.engineBookActs?.();
        if (reads === undefined || going === undefined) return call.reply().line("not_given").fail();
        const what = READS.find((each) => each === text(args.what));
        if (what === undefined) return call.reply().line("migration_what", { what: text(args.what) }).fail();
        const user = call.scope.user;
        const of = text(args.report) === "rehearsal" ? "rehearsal" : "run";
        const chat = text(args.chat);
        const turn = text(args.turn);
        const after = text(args.after);
        const q = text(args.q);
        const row = text(args.row);
        // The page of a list: the setting's size when none is asked, and at most the setting's most.
        const page = async () => {
          const sizes = await reads.sizes();
          return { ...(after === "" ? {} : { after }), limit: Math.min(whole(args.limit) ?? sizes.default, sizes.most) };
        };
        if ((what === "chat" || what === "differences" || what === "failure" || what === "carried" || what === "carried_turn") && chat === "") return call.reply().line("migration_needs", { what, need: "chat" }).fail();
        if (what === "carried_turn" && turn === "") return call.reply().line("migration_needs", { what, need: "turn" }).fail();
        try {
          return await refusing(call, async () => {
            const base = { what, report: of };
            switch (what) {
              case "summary":
                return seen(call, plain(await reads.summary(user)), args, base);
              case "going_back":
                return seen(call, plain(await going.read(user)), args, base);
              case "rows":
                return seen(call, plain(reads.rows(user, of, await page())), args, base);
              case "chats":
                return seen(call, plain(reads.chats(user, of, { ...(await page()), ...(q === "" ? {} : { q }) })), args, base);
              case "chat":
                return seen(call, plain(reads.chat(user, of, chat)), args, base);
              case "differences":
                return seen(call, plain(reads.differences(user, of, chat, await page())), args, base);
              case "items":
                return seen(call, plain(reads.items(user, of, { ...(await page()), ...(q === "" ? {} : { q }), ...(row === "" ? {} : { row }) })), args, base);
              case "text":
                return seen(call, plain(reads.text(user, of)), args, base);
              case "file":
                return seen(call, plain(reads.file(user, of)), args, base);
              case "failure":
                return seen(call, plain(reads.failure(user, chat)), args, base);
              case "carried": {
                const asked = await page();
                const from = whole(args.from);
                return seen(call, plain(await reads.carried(user, chat, { limit: asked.limit, ...(from === undefined ? {} : { from }) })), args, base);
              }
              case "carried_turn":
                return seen(call, plain(reads.carriedTurn(user, chat, turn)), args, base);
            }
          });
        } catch (error) {
          // A turn joined to another (a continue's held turn) is a fact about it, not a fault.
          if (error instanceof JoinedTurnError) return call.reply().line("carried_joined", { turn: error.turn, joined: error.joined }).data({ turn: error.turn, joined: error.joined }).fail();
          throw error;
        }
      },
    },
    {
      name: "migration_switch_on",
      tier: "write",
      properties: { path: TEXT },
      required: ["path"],
      example: { path: "imported/agents/a-name.md" },
      async run(args, call) {
        return await pressing(call, call.deps.services.migrationActs?.(), async (acts, user) => {
          const path = text(args.path);
          if (path === "") return call.reply().line("switch_needs_path").fail();
          const done = await acts.switchOn(user, path);
          if (!done.switched) return call.reply().line("switch_left_off", { from: done.from, to: done.to }).data(plain(done));
          return receipt(call.reply().line("switched_on", { from: done.from, to: done.to }).data(plain(done)), { changed: [done.to], changes: [] });
        });
      },
    },
    {
      name: "migration_connection_pick",
      tier: "write",
      properties: { agent: TEXT, connection: TEXT },
      required: ["agent", "connection"],
      example: { agent: "an-agent", connection: "a-connection-id" },
      async run(args, call) {
        return await pressing(call, call.deps.services.migrationActs?.(), async (acts, user) => {
          const agent = text(args.agent);
          const connection = text(args.connection);
          if (agent === "" || connection === "") return call.reply().line("pick_needs").fail();
          const done = await acts.pick(user, agent, connection);
          return receipt(call.reply().line("picked", { agent, connection, n: done.written.length, one: done.written.length === 1 }).data(plain(done)), { changed: done.written, changes: [] });
        });
      },
    },
    {
      name: "migration_answer",
      tier: "write",
      properties: { chat: TEXT, choice: oneOf(["keep", "discard"]), message: TEXT },
      required: ["chat", "choice"],
      example: { chat: "a-chat-id", choice: "keep" },
      async run(args, call) {
        return await pressing(call, call.deps.services.migrationActs?.(), async (acts, user) => {
          const chat = text(args.chat);
          const choice = text(args.choice) === "discard" ? "discard" : text(args.choice) === "keep" ? "keep" : null;
          if (chat === "" || choice === null) return call.reply().line("answer_needs").fail();
          const message = text(args.message);
          const done = await acts.answer(user, chat, { choice, ...(message === "" ? {} : { message }) });
          return receipt(call.reply().line("answered", { chat, choice, held: done.held, turns: done.turns.length }).data(plain(done)), { changed: [`chat:${chat}`], changes: [] });
        });
      },
    },
    {
      name: "migration_rehearse",
      tier: "write",
      properties: { lumiverse: TEXT, runtime: { anyOf: [{ type: "object", properties: { configDir: TEXT, dataDir: TEXT }, required: ["configDir", "dataDir"] }, { type: "null" }] } },
      required: [],
      example: {},
      async run(args, call) {
        return await pressing(call, call.deps.services.migrationActs?.(), async (acts, user) => {
          const lumiverse = text(args.lumiverse);
          const runtime = args.runtime;
          const folders = isRecord(runtime) && typeof runtime.configDir === "string" && typeof runtime.dataDir === "string" ? { configDir: runtime.configDir, dataDir: runtime.dataDir } : undefined;
          const done = await acts.rehearse(user, { ...(lumiverse === "" ? {} : { lumiverse }), ...(runtime === null ? { runtime: null } : folders === undefined ? {} : { runtime: folders }) });
          return call.reply().line("rehearsed").data(plain(done));
        });
      },
    },
    {
      name: "engine_book_remove",
      asks: true,
      tier: "write",
      properties: { book: TEXT },
      required: ["book"],
      example: { book: "a-book-id" },
      async run(args, call) {
        return await pressing(call, call.deps.services.engineBookActs?.(), async (acts, user) => {
          const book = text(args.book);
          if (book === "") return call.reply().line("book_needs").fail();
          const done = await acts.removeBook(user, book);
          const reply = call.reply().line(done.removed ? "book_removed" : "book_not_removed", { book, n: done.detached.length, why: done.failed ?? "" }).data(plain(done));
          return done.removed ? receipt(reply, { changed: [`book:${book}`], changes: [] }) : reply.fail();
        });
      },
    },
  ],
};
