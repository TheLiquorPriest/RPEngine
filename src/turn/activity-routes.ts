// PLAN §3. A bounded page of run summaries beside the worker's live signals.
// An imported turn can have a run without a Pi session.
import { refuseJoined } from "../store";
import { pgTextArray } from "../store/pg-sql";
import { route, RouteError, runViewShape, shape, usage } from "../app";
import { authenticated, livePress, turnAttempt } from "./auth-scope";
import type { Turns } from "./lane";

const text = shape.text(), num = shape.number(), opt = shape.optional;
const gate = { key: text, taskId: num, conversationId: opt(num) };
const press = shape.object({ generation: text, rev: text, epoch: text, chat: shape.nullable(text),
  run: text, turn: opt(text), attempt: opt(text) });
const active = shape.object({
  ...runViewShape.fields, state: shape.oneOf("working","waiting","paused"), sessionId: text, turn: opt(text), press,
  pendingApprovals: shape.list(shape.object({ ...gate, digest: text, tool: text, preview: opt(shape.json()) })),
  pendingQuestions: shape.list(shape.object({ ...gate, question: text, choices: opt(shape.list(text)) })),
  stop: opt(shape.union(shape.object({ kind: shape.literal("turn"), confirmTurn: text }),
    shape.object({ kind: shape.literal("job"), job: text }), shape.object({ kind: shape.literal("talk"), session: text }))),
});
const history = shape.object({
  run: text, turn: text, session: shape.nullable(text), lead: shape.nullable(text),
  source: shape.literal("history"), state: shape.oneOf("ended","unknown"),
  started: num, ended: shape.nullable(num), usage: shape.nullable(usage),
});
const reply = shape.named("ChatActivity", "Live work and a page of the chat's recorded runs, newest first.",
  shape.object({ asOf: text, active: shape.list(active), runs: shape.list(history), more: shape.yesNo(), next: opt(text) }));

export function activityRoutes(turns: Turns) {
  const { app, harness, runs } = turns;
  return [route({
    method:"GET", path:"/api/v1/chats/:chat/activity", access:"page", group:"live", joined:true,
    does:"Shows active work, pending approvals and questions, and recent runs of this chat.",
    query:{ turn:opt(shape.turnId()), limit:opt(shape.whole({ least:1 })), cursor:opt(text) }, reply,
    async handle({ auth, user, params:{ chat }, query:{ turn,limit = app.config.live.boardReadRows,cursor } }) {
      if (auth.user !== user || !(await authenticated(app,auth))) throw new RouteError(403,"forbidden");
      const store = turns.store.user(user);
      if ((await store.chat(chat))?.deleted != null) throw new RouteError(404,"missing");
      if (turn) await refuseJoined(turns.store.db, user, turn, chat);
      const live = harness.live.running(user).filter(v => v.scope.chat === chat && (!turn || v.scope.turn === turn));
      const active = live.map(v => {
        const held = turnAttempt(runs,v), { pendingApprovals,pendingQuestions } = harness.live.pending(v);
        const state = v.held ? "paused" as const : v.waits?.length ? "waiting" as const : "working" as const;
        return { ...v, state, sessionId:v.scope.session, turn:v.scope.turn, press:livePress(v,held), pendingQuestions,
          pendingApprovals:pendingApprovals.map(({ args, ...gate }) => gate),
          stop:held ? { kind:"turn" as const,confirmTurn:held.turn } : v.what === "job" ? { kind:"job" as const,job:v.run }
            : v.what === "talk" ? { kind:"talk" as const,session:v.scope.session } : undefined };
      });
      const size = Math.min(limit,app.config.live.boardReadRows);
      const rows = turn ? (await runs.ofTurn(user,turn)).reverse().filter(r => r.chat === chat)
        : await runs.ofChatKept(user,chat,size + live.length + 1,cursor);
      const from = turn && cursor ? rows.findIndex(r => r.id === cursor) + 1 : 0;
      if (turn && cursor && !from) throw new RouteError(400,"invalid_cursor");
      const page = rows.slice(from).filter(r => !live.some(v => v.run === r.id));
      const turnIds = page.slice(0,size).map(r => r.turn);
      const leads = turnIds.length === 0 ? [] : await app.db.all<{turn:string;value:string}>(
        `SELECT turn, value FROM turn_ledger_meta WHERE "user"=$1 AND kind='lead' AND key='actor' AND turn = ANY(${pgTextArray("$2")})`,
        [user, JSON.stringify(turnIds)],
      );
      const items = page.slice(0,size).map(r => ({ run:r.id, turn:r.turn, session:r.session || null,
        source:"history" as const, state:r.ended ? "ended" as const : "unknown" as const, started:r.started ?? r.received,
        ended:r.ended, usage:r.usage, lead:r.lead ?? leads.find(l => l.turn === r.turn)?.value ?? null }));
      const more = page.length > size;
      return { asOf:new Date(app.now()).toISOString(),active,runs:items,more,
        next:more ? turn ? items.at(-1)?.run : items.at(-1)?.turn : undefined };
    },
  })];
}
