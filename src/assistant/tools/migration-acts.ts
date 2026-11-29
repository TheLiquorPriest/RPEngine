// The Assistant's `migration_acts` family: what the user presses on the Migration page, beyond reading it: one of his attached files switched on, a
// connection of RPE's picked for the work one of his own agents does, the answer (keep or discard) to a chat today's build left paused, a rehearsal over
// today's data (read-only), and the removal of an engine book of the previous build from Lumiverse. Each calls the functions the page's routes call
// (`migrationActs`, `goingBackActs`), which the migrate and going-back areas give once their routes are made, so each does what the page does, in the same
// words of refusal. What the page's removal does is final, and the user said on the page that he will not go back before it is offered: the tool's text
// says he is asked first and RPE's refusal where he has not. Words: `.tools/<tool>.md`, `.tools/migration_acts.md`, `.prompts/migration_acts-answers.md`.

import type { JsonValue } from "rp-harness/contract";
import { oneOf, TEXT } from "../../iface/kit";
import type { GoingBackActs } from "../../migrate/engine-book";
import type { MigrationActs } from "../../migrate/routes";
import { isRecord } from "../../shared/json";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { plain } from "../plain";
import { refusing } from "../refused";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** What the Migration page's presses do (`migrationActs`), which the migrate area gives once its routes are made. */
    migrationActs: () => MigrationActs;
    /** What the page's removal of an engine book does (`goingBackActs`), which the going-back area gives once its routes are made. */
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

export const family: AssistantFamily = {
  name: "migration_acts",
  tools: [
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
      properties: { lumiverse: TEXT, runtime: {} },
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
