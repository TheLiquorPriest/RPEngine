// The Assistant's `sessions` family: a chat's sessions as the Sessions page lists and changes them (`src/turn/session-routes.ts`): the
// list, one session with what its next turn would carry, a scene's session closed by the user and opened again, a compaction asked
// for and one undone. The tools call the page's own functions (`sessionOps`), so a close is the user's own change in the story record,
// placed after the chat's newest turn, exactly as the page's close is.

import type { JsonValue } from "rp-harness/contracts";
import type { Carry } from "../../app/host-contracts";
import { oneOf, TEXT, TEXTS, WHOLE, YES_NO } from "../../iface/kit";
import { resolveStandingSession } from "../../turn/housekeeping";
import { sessionOps } from "../../turn/session-routes";
import { shouldHideFigures, stripFigures } from "../figures";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { pointedAnswer } from "../outline";
import { plain } from "../plain";
import { refusing } from "../refused";

/** How much of a scene's earlier turns its next turn carries. */
const CARRY: readonly Carry[] = ["continuing", "records", "nothing"];

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Reads a list of strings, also accepting a comma/newline-separated string when given as text (`4.01-means.md` §5.7). */
function stringList(value: JsonValue | undefined): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter((v) => v !== "");
  if (typeof value === "string") return value.split(/[\r\n,]+/).map((v) => v.trim()).filter((v) => v !== "");
  return [];
}

/** The chat a tool `at` a chat works on: the kit never runs one without a chat. */
function chatOf(call: AssistantCall): string {
  if (call.chat === null) throw new Error(`${call.tool} was run without a chat.`);
  return call.chat;
}

/** The page's functions over the chat's sessions, as the turn lane makes the routes' own. */
function opsOf(call: AssistantCall) {
  const { app } = call.deps;
  return sessionOps({ turns: call.deps.turns(), writes: app.writes, files: app.paths.files, log: app.log });
}

export const family: AssistantFamily = {
  name: "sessions",
  tools: [
    {
      name: "sessions_list",
      family: "turn-reads",
      tier: "read",
      replay: "safe",
      right: "sessions.read",
      at: "chat",
      properties: { after: TEXT, limit: WHOLE },
      required: [],
      example: { limit: 20 },
      async run(args, call) {
        const chat = chatOf(call);
        return await refusing(call, async () => {
          const after = text(args.after);
          const limit = typeof args.limit === "number" ? args.limit : undefined;
          const page = await opsOf(call).list(call.scope.user, chat, { ...(after === "" ? {} : { after }), ...(limit === undefined ? {} : { limit }) });
          const reply = call.reply();
          if (page.items.length === 0) return reply.line("sessions_none");
          const hide = await shouldHideFigures(call);
          const itemsData = hide ? stripFigures(plain(page.items)) : plain(page.items);
          return reply.line("sessions_listed", { n: page.items.length, one: page.items.length === 1, more: page.next !== null }).data({ chat, items: itemsData, next: page.next });
        });
      },
    },
    {
      name: "session_read",
      family: "turn-reads",
      tier: "read",
      replay: "safe",
      right: "sessions.read",
      at: "chat",
      properties: { session: TEXT, carry: oneOf(CARRY) },
      required: ["session"],
      example: { session: "a-session-id", carry: "continuing" },
      async run(args, call) {
        const chat = chatOf(call);
        return await refusing(call, async () => {
          const asked = CARRY.find((c) => c === args.carry);
          const rawSession = text(args.session);
          const ops = opsOf(call);
          const hide = await shouldHideFigures(call);
          // Support both session id (`sess-...`) and standing session key/name (`@gm`, `@character:<id>`, played name).
          let sessionId = rawSession;
          let standingKey: string | null = null;
          if (rawSession.startsWith("@") || !(await call.deps.turns().harness.sessions.get({ user: call.scope.user, chat, session: rawSession }))) {
            const matched = await resolveStandingSession(call.deps.turns(), call.scope.user, chat, rawSession).catch(() => null);
            if (matched !== null) {
              sessionId = matched.view.session;
              standingKey = matched.view.key;
            }
          }
          const read = await ops.read(call.scope.user, chat, sessionId, asked);
          const holding =
            standingKey !== null || read.session.kind === "standing"
              ? await ops.holding(call.scope.user, chat, standingKey ?? read.session.key ?? read.session.id).catch(() => null)
              : null;
          const turns = read.session.turns;
          const compactions = read.compactions.length;
          const payload = { chat, ...plainObject(read), ...(holding === null ? {} : { holding: plain(holding) }) };
          const outData = hide ? stripFigures(payload) : payload;
          return call
            .reply()
            .line("session_read", { session: read.session.id, kind: read.session.kind, state: read.session.state, turns, one: turns === 1, carry: read.carry, compactions, oneCompaction: compactions === 1 })
            .data(outData);
        });
      },
    },
    {
      name: "session_close",
      asks: true,
      tier: "write",
      at: "chat",
      properties: { session: TEXT },
      required: ["session"],
      example: { session: "a-session-id" },
      async run(args, call) {
        const chat = chatOf(call);
        return await refusing(call, async () => {
          const closed = await opsOf(call).close(call.scope.user, chat, text(args.session));
          const reply = call.reply().line("session_closed", { session: closed.session.id, scene: closed.scene ?? "", change: closed.change ?? "", changed: closed.change !== null }).data({ chat, session: plain(closed.session), scene: closed.scene, change: closed.change });
          // The page's Undo of a close is its reopen, which takes back that change and opens the session again: session_reopen, naming it.
          return receipt(reply, { changed: [`session:${closed.session.id}`], changes: [] });
        });
      },
    },
    {
      name: "session_reopen",
      tier: "write",
      at: "chat",
      properties: { session: TEXT, change: WHOLE },
      required: ["session"],
      example: { session: "a-session-id", change: 12 },
      async run(args, call) {
        const chat = chatOf(call);
        return await refusing(call, async () => {
          const change = typeof args.change === "number" ? args.change : undefined;
          const reopened = await opsOf(call).reopen(call.scope.user, chat, text(args.session), change);
          const reply = call.reply().line("session_reopened", { session: reopened.session.id, change: change ?? "", taken: change !== undefined }).data({ chat, session: plain(reopened.session) });
          return receipt(reply, { changed: [`session:${reopened.session.id}`], changes: [] });
        });
      },
    },
    {
      name: "session_compact",
      tier: "write",
      at: "chat",
      properties: { session: TEXT },
      required: ["session"],
      example: { session: "a-session-id" },
      async run(args, call) {
        const chat = chatOf(call);
        return await refusing(call, async () => {
          const done = await opsOf(call).compact(call.scope.user, chat, text(args.session));
          const reply = call.reply();
          const data = { chat, session: plain(done.session), asked: done.asked, already: done.already, turns: done.turns, kept: done.kept };
          // A session RPH finds no turns to summarize in is not marked: nothing was changed, and the answer says why.
          if (!done.asked) return reply.line("session_compact_nothing", { session: done.session.id, turns: done.turns, kept: done.kept }).data(data);
          reply.line(done.already ? "session_compact_already" : "session_compact_asked", { session: done.session.id }).data(data);
          return done.already ? reply : receipt(reply, { changed: [`session:${done.session.id}`], changes: [] });
        });
      },
    },
    {
      name: "session_uncompact",
      tier: "write",
      at: "chat",
      properties: { session: TEXT, compaction: TEXT },
      required: ["session", "compaction"],
      example: { session: "a-session-id", compaction: "a-compaction-id" },
      async run(args, call) {
        const chat = chatOf(call);
        return await refusing(call, async () => {
          const session = text(args.session);
          const compaction = text(args.compaction);
          const done = await opsOf(call).uncompact(call.scope.user, chat, session, compaction);
          const reply = call.reply().line("session_uncompacted", { session, compaction, n: done.compactions.length }).data({ chat, session, compactions: plain(done.compactions) });
          return receipt(reply, { changed: [`session:${session}`], changes: [] });
        });
      },
    },
    {
      name: "session_measurements",
      tier: "read",
      replay: "safe",
      properties: { after: TEXT, limit: WHOLE },
      required: [],
      example: { limit: 20 },
      async run(args, call) {
        const after = text(args.after);
        const limit = typeof args.limit === "number" ? args.limit : undefined;
        const page = await opsOf(call).measurements(call.scope.user, { ...(after === "" ? {} : { after }), limit: limit ?? opsOf(call).pageSize() });
        const reply = call.reply();
        if (page.items.length === 0) return reply.line("measurements_none");
        return reply.line("measurements_listed", { n: page.items.length, one: page.items.length === 1, more: page.next !== null, next: page.next ?? "" }).data({ items: plain(page.items), next: page.next });
      },
    },
    {
      name: "session_measurement",
      tier: "read",
      replay: "safe",
      properties: { id: TEXT, at: TEXT, offset: WHOLE },
      required: ["id"],
      example: { id: "a-report-id" },
      async run(args, call) {
        const id = text(args.id);
        if (id === "") return call.reply().line("measurement_needed").fail();
        return await refusing(call, async () => {
          const report = plain(opsOf(call).measurement(call.scope.user, id));
          const lines = { whole: "measurement_read", outline: "read_outline", piece: "read_piece", badPointer: "read_bad_pointer", nothingAt: "read_nothing_at" };
          const base = { id };
          return pointedAnswer(call.reply(), report, { at: text(args.at), offset: typeof args.offset === "number" && Number.isInteger(args.offset) ? args.offset : undefined, chars: call.settings.worldChars }, lines, base, base);
        });
      },
    },
    {
      name: "session_say",
      tier: "write",
      at: "chat",
      properties: { session: TEXT, text: TEXT, wake: YES_NO },
      required: ["session", "text"],
      example: { session: "@gm", text: "Keep the harbor quiet tonight.", wake: false },
      async run(args, call) {
        const chat = chatOf(call);
        return await refusing(call, async () => {
          const done = await opsOf(call).say(call.scope.user, chat, text(args.session), text(args.text), { wake: args.wake === true });
          const reply = call.reply().data({ chat, ...plainObject(done) });
          return receipt(reply, { changed: [`session:${done.key}`], changes: [] });
        });
      },
    },
    {
      name: "session_tidy",
      tier: "write",
      at: "chat",
      properties: { session: TEXT, how: oneOf(["ask", "hand"] as const), preview: YES_NO },
      required: ["session"],
      example: { session: "@gm", how: "ask", preview: true },
      async run(args, call) {
        const chat = chatOf(call);
        return await refusing(call, async () => {
          const how = args.how === "hand" ? "hand" : "ask";
          const preview = args.preview === true;
          const done = await opsOf(call).tidy(call.scope.user, chat, text(args.session), { how, preview });
          const reply = call.reply().data({ chat, ...plainObject(done) });
          return preview ? reply : receipt(reply, { changed: [`session:${done.key}`], changes: [] });
        });
      },
    },
    {
      name: "session_let_go",
      tier: "write",
      at: "chat",
      properties: { session: TEXT, names: TEXTS, handoff: YES_NO, note: TEXT, why: TEXT },
      required: ["session"],
      example: { session: "@gm", names: ["piece:t-1"], why: "Earlier turn is finished." },
      async run(args, call) {
        const chat = chatOf(call);
        return await refusing(call, async () => {
          const handoff = args.handoff === true;
          const names = stringList(args.names);
          const note = text(args.note);
          const why = text(args.why);
          const done = await opsOf(call).letGo(call.scope.user, chat, text(args.session), {
            ...(handoff ? { handoff: true } : { names }),
            ...(note === "" ? {} : { note }),
            ...(why === "" ? {} : { why }),
          });
          const reply = call.reply().data({ chat, ...plainObject(done) });
          if (!done.ok) return reply.fail();
          return receipt(reply, { changed: [`session:${done.key}`], changes: [] });
        });
      },
    },
    {
      name: "session_pause",
      tier: "write",
      at: "chat",
      properties: { session: TEXT, go: YES_NO },
      required: ["session"],
      example: { session: "@gm", go: false },
      async run(args, call) {
        const chat = chatOf(call);
        return await refusing(call, async () => {
          const go = args.go === true;
          const done = await opsOf(call).pauseStanding(call.scope.user, chat, text(args.session), { go });
          const reply = call.reply().data({ chat, go, ...plainObject(done) });
          return done.done ? receipt(reply, { changed: [`session:${done.key}`], changes: [] }) : reply;
        });
      },
    },
    {
      name: "session_stop",
      asks: true,
      tier: "write",
      at: "chat",
      properties: { session: TEXT },
      required: ["session"],
      example: { session: "@gm" },
      async run(args, call) {
        const chat = chatOf(call);
        return await refusing(call, async () => {
          const done = await opsOf(call).stopStanding(call.scope.user, chat, text(args.session));
          const reply = call.reply().data({ chat, ...plainObject(done) });
          return done.done ? receipt(reply, { changed: [`session:${done.key}`], changes: [] }) : reply;
        });
      },
    },
    {
      name: "sessions_housekeeping",
      tier: "write",
      at: "chat",
      properties: { how: oneOf(["hand", "ask"] as const), preview: YES_NO },
      required: [],
      example: { how: "hand", preview: true },
      async run(args, call) {
        const chat = chatOf(call);
        return await refusing(call, async () => {
          const how = args.how === "ask" ? "ask" : "hand";
          const preview = args.preview === true;
          const done = await opsOf(call).housekeeping(call.scope.user, chat, { how, preview });
          const reply = call.reply().data({ chat, ...plainObject(done) });
          if (preview) return reply;
          const changed = "results" in done ? done.results.map((r) => `session:${r.key}`) : [`chat:${chat}:sessions`];
          return receipt(reply, { changed, changes: [] });
        });
      },
    },
  ],
};

/** A typed view as the object its data is. */
function plainObject(value: object): Record<string, JsonValue> {
  const out = plain(value);
  return typeof out === "object" && out !== null && !Array.isArray(out) ? out : {};
}
