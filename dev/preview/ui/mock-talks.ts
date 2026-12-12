// The Assistant's threads in the preview (src/turn/talk-routes.ts): its routes over threads kept in memory while the preview runs,
// and an invented agent that answers each message on the live socket as RPE's sink and trace would: its run beginning, its thinking
// and words in pieces, one tool call that changes something (its receipt with two changes, which Undo takes), its end. A message
// sent while it works joins that work as a steer. Nothing here is RPE's; it shows the page.

import type { LiveEvent, TalkEntryShown, TalkShown } from "../../../src/shared/api";
import { LIVE_JOBS } from "../../../src/shared/api";

const answer = (status: number, body: unknown): Response => Response.json(body, { status, headers: { "cache-control": "no-store" } });

interface Thread {
  talk: TalkShown;
  entries: TalkEntryShown[];
  timers: ReturnType<typeof setTimeout>[];
}

const threads = new Map<string, Thread>();
let made = 0;
let changes = 100;
const AGENT = { id: "assistant", definition: "assistant" };

/** Sends an event on the thread's channel (its chat's, or no chat's). */
export type Send = (channel: string, event: Omit<LiveEvent, "chat" | "seq" | "at">) => void;

function respond(thread: Thread, message: string, send: Send): void {
  const channel = thread.talk.chat ?? LIVE_JOBS;
  const id = thread.talk.id;
  const run = `run-talk-${++made}`;
  thread.talk = { ...thread.talk, run, last: Date.now(), state: "open" };
  const trace = (kind: string, more: object = {}) => send(channel, { kind: "trace", data: { seq: 0, run, scope: { user: "u", ...(thread.talk.chat === null ? {} : { chat: thread.talk.chat }), session: id }, at: Date.now(), agent: AGENT, event: { kind, ...more } } } as never);
  const piece = (say: string, text?: string) => send(channel, { kind: "talk", data: { talk: id, say, ...(text === undefined ? {} : { text }), agent: "assistant" } } as never);
  const steps: [number, () => void][] = [];
  const at = (ms: number, step: () => void) => steps.push([ms, step]);
  at(100, () => trace("run_started", { run: "talk", lead: "assistant" }));
  const thinking = `He asks: "${message.slice(0, 60)}". I should look at the world first, then change only what he asked, and say what each change did.`;
  thinking.split(" ").forEach((word, i) => at(300 + i * 60, () => piece("thinking", `${word} `)));
  const call = `call-${made}`;
  const t0 = 300 + thinking.split(" ").length * 60;
  at(t0 + 100, () => {
    thread.entries.push({ kind: "agent", id: `${id}-a${made}`, at: Date.now(), agent: AGENT, text: "", thinking }, { kind: "tool", id: `${id}-t${made}`, at: Date.now(), agent: AGENT, call, tool: "world_apply", arguments: { operations: [{ op: "set", entity: "the_lighthouse", field: "colour", value: "red" }] }, answer: "", changes: [], undone: [], worded: [] });
    trace("tool_started", { tool: "world_apply", call });
  });
  const ids = [++changes, ++changes];
  at(t0 + 1200, () => {
    const tool = thread.entries.find((e) => e.kind === "tool" && e.call === call);
    if (tool !== undefined && tool.kind === "tool") {
      tool.answer = `Set the lighthouse's colour to red.{"receipt":{"changed":["the_lighthouse.colour","the_lighthouse.lit"],"changes":[${ids.join(",")}]}}`;
      tool.changes = ids;
      tool.worded = [
        { change: ids[0] as number, op: "set", words: "The lighthouse's colour is red.", with: [ids[1] as number] },
        { change: ids[1] as number, op: "set", words: "The lighthouse is lit at dusk.", with: [ids[0] as number] },
      ];
    }
    trace("tool_ended", { tool: "world_apply", call });
  });
  const words = "Done: **the lighthouse** is red now, and lit at dusk. Each change has its *Undo* above, if you would rather keep it white.";
  words.split(" ").forEach((word, i) => at(t0 + 1500 + i * 80, () => piece("content", `${word} `)));
  const t1 = t0 + 1500 + words.split(" ").length * 80;
  at(t1 + 100, () => {
    thread.entries.push({ kind: "agent", id: `${id}-w${made}`, at: Date.now(), agent: AGENT, text: words });
    thread.talk = { ...thread.talk, run: null, last: Date.now() };
    piece("finish");
    trace("run_ended", { outcome: "done" });
  });
  thread.timers = steps.map(([ms, step]) => setTimeout(step, ms));
}

/** The talks routes, or null for any other path. */
export async function talksAnswer(request: Request, url: URL, send: Send): Promise<Response | null> {
  const path = url.pathname;
  if (path === "/api/v1/talks" && request.method === "GET") {
    const chat = url.searchParams.get("chat");
    const items = [...threads.values()].map((t) => t.talk).filter((t) => (chat === "none" ? t.chat === null : t.chat === chat)).sort((a, b) => b.opened - a.opened);
    return answer(200, { items, next: null });
  }
  if (path === "/api/v1/talks" && request.method === "POST") {
    const body = (await request.json()) as { chat: string | null; message: string };
    const id = `talk-${crypto.randomUUID()}`;
    const thread: Thread = { talk: { id, chat: body.chat, agent: "assistant", opened: Date.now(), last: Date.now(), state: "open", run: null, first: body.message.split("\n")[0] ?? "" }, entries: [{ kind: "user", id: `${id}-u0`, at: Date.now(), text: body.message }], timers: [] };
    threads.set(id, thread);
    respond(thread, body.message, send);
    return answer(200, { talk: thread.talk });
  }
  const one = /^\/api\/v1\/talks\/([^/]+)(?:\/(messages|stop|close|changes\/(\d+)\/undo))?$/.exec(path);
  const thread = one === null ? undefined : threads.get(decodeURIComponent(one[1] as string));
  if (one === null) return null;
  if (thread === undefined) return answer(404, { error: "There is no such thread of yours." });
  const what = one[2];
  if (what === undefined) return answer(200, { talk: thread.talk, entries: thread.entries, before: null });
  if (what === "messages") {
    const body = (await request.json()) as { message: string };
    const busy = thread.talk.run !== null;
    thread.entries.push({ kind: "user", id: `${thread.talk.id}-u${thread.entries.length}`, at: Date.now(), text: body.message, ...(busy ? { steer: true as const } : {}) });
    if (!busy) respond(thread, body.message, send);
    return answer(202, { talk: thread.talk });
  }
  if (what === "stop") {
    const stopped = thread.talk.run !== null;
    for (const t of thread.timers) clearTimeout(t);
    if (stopped) thread.entries.push({ kind: "agent", id: `${thread.talk.id}-s${thread.entries.length}`, at: Date.now(), agent: AGENT, text: "", error: true });
    thread.talk = { ...thread.talk, run: null };
    return answer(200, { stopped, talk: thread.talk });
  }
  if (what === "close") {
    thread.talk = { ...thread.talk, state: "closed" };
    return answer(200, { talk: thread.talk });
  }
  return answer(200, { recorded: [`c-${Number(one[3]) + 1000}`], left: [], leftWords: [] });
}
