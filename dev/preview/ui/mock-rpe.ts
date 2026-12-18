// A stand-in RPE for the preview of the new pages: the routes they call, answered from the invented
// recorded turn (test/ui/recorded.ts), and the live socket, which plays that turn as it was recorded,
// in real time, the first time a page follows a chat (and again on `/preview/play`). Any chat id is served the same
// turn, but for a chat the list says RPE has not played yet (one a migration imported), which has none.
// Any bearer is taken: the preview proves the pages, not RPE's auth. Nothing is kept. Where the tokens went (a turn's use, a span
// of calls, the reading in of older ones) is answered from the same turn and from invented sums (test/ui/usage-recorded.ts).
//
// Preview controls, outside RPE's API (`previewControl`):
// - `/preview/extension?state=well|unregistered|missing`: how RPE says its extension in Lumiverse stands.
// - `/preview/play?chat=<chat>`: plays the recorded turn again in the chat as a new turn, once the last has ended.
// - `/preview/continue?chat=<chat>`: continues the turn played last in the chat, as RPE runs a continue:
//   the same turn run again under the same run id, its records numbered from 1 again.
// - `/preview/migration?run=yes|no`: whether a migration has run (mock-migration.ts).
// - `/preview/session?ends=none|soon|later` and `/preview/builds?disk=same|newer`: the web key's end and
//   the builds line (mock-records.ts, which also answers Cast, Story, Settle now, the bootstrap and jobs).
//
// Connections are kept in memory while the preview runs, so the Connections page can add, change and
// remove them; a key sent is never kept, only that one was. So are the agents' files and settings the
// Files and Settings pages change (mock-tree.ts, mock-settings.ts). Build's routes and the Play page's
// taps are not served: the stand-in answers them as RPE answers a route it does not have.

import { proofOf, sha256Hex, PROOF_PATH } from "../../../src/shared/page-proof";
import type { Server, ServerWebSocket, WebSocketHandler } from "bun";
import type { TurnLedgerReply, ModelLimit, ProviderOffer, TraceDelta, TraceRecord } from "../../../src/shared/api";
type ConnectionView = Omit<ConnectionShown, "key" | "limitsInForce"> & { key: { set: boolean; waiting: boolean } | null };
import type { ConnectionShown, ExtensionStatusReply, LiveEvent, ReplyPiece, RunShown, SaveConnection, TurnReply } from "../../../src/shared/api";
import { addUsage, emptyUsage } from "../../../src/shared/usage-sum";
import { CHATS, CONTINUED, earlierTurn, EARLIER, RECORDED, RUN, summaryOf, T0, turnOf, worldAt } from "../../../test/ui/recorded";
import { READ_IN, turnUse, usageSpan, withUse } from "../../../test/ui/usage-recorded";
import { migrationAnswer, migrationControl } from "./mock-migration";
import { previewLink, rphAnswer } from "./mock-rph";
import { playAnswer, gmAnswer } from "./mock-play";
import { recordsAnswer, recordsControl } from "./mock-records";
import { settingsAnswer } from "./mock-settings";
import { treeAnswer } from "./mock-tree";

/** How long before the run began the request reached RPE, as the recorded turn has it. */
const INTAKE_MS = 240;

interface Playing {
  chat: string;
  run: string;
  /** Where each run of the turn begins in `events`: a continue plays it again. */
  starts: number[];
  /** When the request for the run playing last reached RPE. */
  received: number;
  /** The events played so far, as the hub sent them. */
  events: LiveEvent[];
  timers: ReturnType<typeof setTimeout>[];
  done: boolean;
}

export interface PreviewSocket {
  follows: Set<string>;
  link?: ReturnType<typeof previewLink>;
}

const sockets = new Set<ServerWebSocket<PreviewSocket>>();
const seqs = new Map<string, number>();
const playing = new Map<string, Playing>();
/** Every turn played while the preview runs, by its id: one played before stays readable once another plays. */
const played = new Map<string, Playing>();
let runs = 30;

const STANDINGS: Readonly<Record<string, ExtensionStatusReply>> = {
  well: { registered: true, why: null, missing: [], stopped: null },
  unregistered: { registered: false, why: "RPE has not heard from its extension in Lumiverse since it started.", missing: null, stopped: null },
  missing: { registered: true, why: null, missing: [{ permission: "interceptor", why: "to tag each reply RPE plays with its chat and its turn" }], stopped: null },
};
let standing: ExtensionStatusReply = STANDINGS.well as ExtensionStatusReply;

function publish(event: LiveEvent): void {
  const text = JSON.stringify({ type: "events", chat: event.chat, events: [event] });
  for (const ws of sockets) if (ws.data.follows.has(event.chat)) ws.send(text);
}

/** Sends a relay event on a channel, numbered as the hub numbers it. */
function sendOn(channel: string, event: unknown): void {
  const seq = (seqs.get(channel) ?? 0) + 1;
  seqs.set(channel, seq);
  publish({ ...event as object, chat: channel, seq, at: Date.now() } as LiveEvent);
}

/** An event of a recording, as it is played for `chat` now: its chat, its run and its times moved on by `shift`. */
function retarget(event: LiveEvent, play: Playing, shift: number): LiveEvent {
  const seq = (seqs.get(play.chat) ?? 0) + 1;
  seqs.set(play.chat, seq);
  let data: unknown = event.data;
  if (event.kind === "trace") {
    const r = event.data as unknown as TraceRecord;
    data = { ...r, run: play.run, at: r.at + shift, scope: { ...r.scope, chat: play.chat, turn: play.run }, ...(r.parent === undefined ? {} : { parent: { ...r.parent, run: play.run } }) };
  } else if (event.kind === "delta") {
    // The recording's own delta, as test/ui/recorded.ts made it.
    const delta = event.data as unknown as TraceDelta;
    data = { ...delta, run: play.run, at: delta.at + shift };
  } else if (event.kind === "reply") data = { ...(event.data as unknown as ReplyPiece), run: play.run };
  return { chat: play.chat, seq, kind: event.kind, at: event.at + shift, data } as LiveEvent;
}

/** Plays `recording` for the play from `begins`, in real time. */
function schedule(p: Playing, recording: readonly LiveEvent[], begins: number): void {
  const now = Date.now();
  const first = recording[0]?.at ?? 0;
  for (const event of recording) {
    p.timers.push(
      setTimeout(() => {
        const out = retarget(event, p, begins - first);
        p.events.push(out);
        publish(out);
        if (event === recording.at(-1)) p.done = true;
      }, begins - now + (event.at - first)),
    );
  }
}

/** The chats the list says RPE has not played yet: no turn of theirs is listed or played. */
const UNPLAYED: ReadonlySet<string> = new Set(CHATS.chats.flatMap((c) => (c.played ? [] : [c.id])));

/** Plays the recorded turn in `chat` as a new turn: on the chat's first follow, or `again` once its last turn has ended. False when it plays nothing. */
function play(chat: string, again = false): boolean {
  const current = playing.get(chat);
  if (UNPLAYED.has(chat) || (current !== undefined && (!current.done || !again))) return false;
  const begins = Date.now() + 1000;
  const p: Playing = { chat, run: `turn-${++runs}`, starts: [0], received: begins - INTAKE_MS, events: [], timers: [], done: false };
  playing.set(chat, p);
  played.set(p.run, p);
  schedule(p, RECORDED, begins);
  return true;
}

/** Continues the turn played last in `chat`, once it has ended: false when none has. */
function playContinue(chat: string): boolean {
  const p = playing.get(chat);
  if (p === undefined || !p.done) return false;
  const begins = Date.now() + 1000;
  p.starts.push(p.events.length);
  p.received = begins - INTAKE_MS;
  p.done = false;
  schedule(p, CONTINUED, begins);
  return true;
}

/** The turn played in a chat as RPE's route answers it: what its latest run says, the records of all its runs from `from`, each run by its own id, and what all its runs spent. */
function playedTurn(p: Playing, from = 1): TurnReply {
  const runs = p.starts.map((start, i) => {
    const [run] = turnOf(p.events.slice(start, p.starts[i + 1]), { run: p.run, chat: p.chat, received: p.received, from }).runs;
    return { ...(run as RunShown), id: `${p.run}.${i + 1}`, nth: i + 1, kind: i === 0 ? ("new" as const) : ("continue" as const) };
  });
  const latest = turnOf(p.events.slice(p.starts.at(-1) ?? 0), { run: p.run, chat: p.chat, received: p.received });
  const records = p.events.filter((e) => e.kind === "trace").map((e) => e.data as unknown as TraceRecord);
  const usage = emptyUsage();
  for (const r of runs) addUsage(usage, r.usage);
  return { ...latest, kind: p.starts.length > 1 ? "continue" : latest.kind, usage, trace: records.filter((r) => r.seq >= from), runs };
}

/** An invented turn folder, as RPE writes one (plan §5.3): the file's path below the folder, and its text. */
function folderOf(detail: TurnReply): Map<string, string> {
  const files = new Map<string, string>(Object.entries(FOLDER));
  for (const run of detail.runs) {
    for (const request of run.requests) {
      const asked = request.definition === "author" ? "Ash asks Moira why the lamp went dark last night." : `The Author asks the ${request.definition} for its part in the lamp room.`;
      files.set(request.file, JSON.stringify({ messages: [{ role: "system", text: `You are the ${request.definition} of a story set on a lighthouse at Calder Point.` }, { role: "user", text: asked }] }));
    }
  }
  return files;
}

const FOLDER: Readonly<Record<string, string>> = {
  "briefing.md": "## Turn facts\nA new reply. The player's character, Ash, speaks to Moira in the lamp room.\n\n## Lore map\n- [e-12] Calder Point lighthouse: place; defines the tower and its lamp.\n- [e-31] Moira Vell: character; defines her years as keeper.\n- [e-40] The wreck of the Saltmarsh: event; defines the night the lamp went dark.\n",
  "world-state.md": "## The horizon: the lamp room, Calder Point lighthouse\nDate and time: 12 Nov, late evening (from the region).\nWeather: north wind and sleet (from the coast).\n\nMap, 5 by 3 squares:\n. . L . .\n. A . M .\n. . s . .\nA: Ash, by the stairs. M: Moira, at the logbook. L: the lamp, dark. s: the stair head.\n\n## The chain above\n- Calder Point: a headland, the village below it.\n",
  "active-wi-content.md": "# Lore map\n\n- [e-12] Calder Point lighthouse, 310 tokens (as last turn) (you kept it whole last turn)\n- [e-31] Moira Vell, 540 tokens (new this turn)\n- [e-40] The wreck of the Saltmarsh, 220 tokens (as last turn) (you let it go last turn)\n\n# The lore that activated for this prompt\n\nEvery entry this scene's prompts have held is listed in sessions/s-ash/cache/ACTIVATED-LORE.md\n\n- [e-12] Calder Point lighthouse, from Calder Point, activated by constant, 310 tokens: sessions/s-ash/cache/lore-e-12-5c1f0a7d3b2e9c44.md\n",
  "turn.json": `${JSON.stringify({ kind: "new", lore: ["wbe-0071", "wbe-0102"], loreMap: ["e-12", "e-31", "e-40"] }, null, 2)}\n`,
};

/** A turn's folder as the files route lists it: each file, and each folder with what its files hold. */
function folderList(files: Map<string, string>): { name: string; bytes: number; folder: boolean }[] {
  const entries = [...files].map(([name, text]) => ({ name, bytes: new TextEncoder().encode(text).length, folder: false }));
  const folders = [...new Set(entries.flatMap((e) => (e.name.includes("/") ? [e.name.slice(0, e.name.lastIndexOf("/"))] : [])))];
  return [...folders.map((name) => ({ name, bytes: entries.filter((e) => e.name.startsWith(`${name}/`)).reduce((n, e) => n + e.bytes, 0), folder: true })), ...entries].sort((a, b) => a.name.localeCompare(b.name));
}

/** Stops the turn playing for `chat`: what is left is not played, and the run ends stopped. */
function stop(chat: string, run: string): boolean {
  const p = playing.get(chat);
  if (p === undefined || p.done || p.run !== run) return false;
  for (const timer of p.timers) clearTimeout(timer);
  p.done = true;
  const records = p.events.slice(p.starts.at(-1) ?? 0).filter((e) => e.kind === "trace").map((e) => e.data as unknown as TraceRecord);
  const last = records.at(-1);
  const record: TraceRecord = { seq: (last?.seq ?? 0) + 1, run: p.run, scope: { user: "user-1", chat, session: "session-4", turn: p.run }, at: Date.now(), agent: { id: "a1", definition: "author" }, event: { kind: "run_ended", outcome: { status: "stopped", released: false, usage: playedTurn(p).usage, error: { code: "stopped" } } } };
  const seq = (seqs.get(chat) ?? 0) + 1;
  seqs.set(chat, seq);
  const event: LiveEvent = { chat, seq, kind: "trace", at: record.at, data: record };
  p.events.push(event);
  publish(event);
  return true;
}

function detailOf(chat: string, turn: string, from: number): TurnReply | null {
  const p = playing.get(chat);
  const was = played.get(turn);
  if (was !== undefined && was.chat === chat) return playedTurn(was, from);
  if (p === undefined && turn === RUN) return turnOf(RECORDED, { run: RUN, chat, received: T0 - INTAKE_MS, from });
  return earlierTurn(turn, chat);
}

const answer = (status: number, body: unknown): Response => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** The preview's controls: how RPE says its extension stands, and a continue of a chat's last turn. */
export function previewControl(url: URL): Response {
  if (url.pathname === "/preview/extension") {
    const next = STANDINGS[url.searchParams.get("state") ?? ""];
    if (next === undefined) return answer(400, { error: `state is one of ${Object.keys(STANDINGS).join(", ")}.` });
    standing = next;
    return answer(200, standing);
  }
  if (url.pathname === "/preview/play") {
    const chat = url.searchParams.get("chat") ?? "";
    return play(chat, true) ? answer(200, { playing: playing.get(chat)?.run }) : answer(409, { error: `Chat ${chat} has a turn playing, or is one RPE has not played.` });
  }
  if (url.pathname === "/preview/continue") {
    const chat = url.searchParams.get("chat") ?? "";
    return playContinue(chat) ? answer(200, { continued: playing.get(chat)?.run }) : answer(409, { error: `No turn of ${chat} has ended to continue.` });
  }
  if (url.pathname === "/preview/migration") return migrationControl(url);
  return recordsControl(url) ?? answer(404, { error: `The preview has no ${url.pathname}.` });
}

const PROVIDERS: ProviderOffer[] = [
  { id: "anthropic", name: "Anthropic", auth: ["key", "signin"], apis: ["anthropic-messages"], needsBaseUrl: false, embeds: false, draws: false, classifies: false, writes: true, settings: [] },
  {
    id: "cloudflare-ai-gateway",
    name: "Cloudflare AI Gateway",
    auth: ["key"],
    apis: ["openai-responses", "anthropic-messages", "openai-completions"],
    needsBaseUrl: false,
    embeds: false,
    draws: false,
    classifies: false,
    writes: true,
    settings: [
      { name: "CLOUDFLARE_ACCOUNT_ID", label: "Cloudflare account ID", about: "The ID of your Cloudflare account, as its dashboard shows it. It becomes part of the address your requests go to." },
      { name: "CLOUDFLARE_GATEWAY_ID", label: "AI Gateway ID", about: "The name of your gateway, as Cloudflare's AI Gateway page lists it. It becomes part of the address your requests go to." },
    ],
  },
  { id: "deepseek", name: "DeepSeek", auth: ["key"], apis: ["openai-completions"], needsBaseUrl: false, embeds: false, draws: false, classifies: false, writes: true, settings: [] },
  { id: "openai-codex", name: "OpenAI Codex", auth: ["signin"], apis: ["openai-codex-responses"], needsBaseUrl: false, embeds: false, draws: false, classifies: false, writes: true, settings: [] },
  { id: "openai-compatible", name: "OpenAI-compatible", auth: ["key", "none"], apis: ["openai-completions", "openai-responses"], needsBaseUrl: true, embeds: true, draws: false, classifies: false, writes: true, settings: [] },
];
let connections: ConnectionView[] = [
  { id: "c-flash", name: "Flash", provider: "deepseek", auth: "key", model: "deepseek-v4-flash", effort: "high", default: true, key: { set: true, waiting: false } },
  { id: "c-pro", name: "Pro", provider: "deepseek", auth: "key", model: "deepseek-v4-pro", default: false, key: { set: true, waiting: false } },
  { id: "c-gateway", name: "Gateway", provider: "cloudflare-ai-gateway", auth: "key", api: "openai-responses", settings: { CLOUDFLARE_ACCOUNT_ID: "acct-preview", CLOUDFLARE_GATEWAY_ID: "gw-preview" }, default: false, key: { set: true, waiting: false } },
  { id: "c-codex", name: "Codex", provider: "openai-codex", auth: "signin", default: false, key: null, signedIn: false },
];
let madeConnections = 4;
let madeFlows = 0;
const previewSignIns = new Map<string, { signedIn: boolean; until: number | null; flow: string | null; ended: string | null; polls: number }>();

/** What pi's catalog says of the preview's known models: invented figures. */
const PI_LIMITS: Readonly<Record<string, { contextWindow: number; maxTokens: number }>> = { "deepseek-v4-flash": { contextWindow: 128_000, maxTokens: 8_192 }, "deepseek-flash": { contextWindow: 1_000_000, maxTokens: 384_000 } };
/** The provider has no model of the Pro connection's name, and answers its calls as another of its models. */
const ANSWERS_AS: Readonly<Record<string, string>> = { "deepseek-v4-pro": "deepseek-flash" };

/** A connection as the routes show it: nothing of its key, and its model's limits in force, the user's own over pi's. */
function shown(c: ConnectionView): ConnectionShown {
  const { key, ...rest } = c;
  const own = c.model === undefined ? undefined : c.limits?.[c.model];
  const pi = c.model === undefined ? undefined : PI_LIMITS[c.model];
  const limit = (mine: number | undefined, theirs: number | undefined): ModelLimit | null => (mine !== undefined ? { tokens: mine, from: "user" } : theirs !== undefined ? { tokens: theirs, from: "pi" } : null);
  return { ...rest, key: key === null ? null : { set: key.set }, limitsInForce: c.model === undefined ? null : { contextWindow: limit(own?.contextWindow, pi?.contextWindow), maxTokens: limit(own?.maxTokens, pi?.maxTokens), pictures: null, audio: null, video: null, cost: null, asked: [] } };
}

/** The connection routes, over the list in memory: what the pages send, answered in the shapes the routes answer in. A test answers at once: as the model the provider answers to (with that model's limits, as the route gives them) when a key is set, else as a provider that refuses. */
async function connectionsAnswer(request: Request, path: string): Promise<Response> {
  if (path === "/api/v1/connections/pictures/test" && request.method === "POST") {
    return answer(200, { ok: false, status: "none", error: "Choose both a connection and a model for pictures before testing." });
  }
  if (path === "/api/v1/connections" && request.method === "GET") return answer(200, { connections: connections.map(shown), default: connections.find((c) => c.default)?.id ?? null, providers: PROVIDERS });
  const at = /^\/api\/v1\/connections(?:\/([^/]+))?(\/default|\/test|\/models|\/signin(?:\/finish|\/cancel)?)?$/.exec(path);
  const id = at?.[1] === undefined ? null : decodeURIComponent(at[1]);
  const was = connections.find((c) => c.id === id);
  if (at === null || (id !== null && was === undefined)) return answer(404, { error: `RPE has no ${request.method} ${path}.` });
  if (at[2]?.startsWith("/signin") && was !== undefined) {
    const offer = PROVIDERS.find((p) => p.id === was.provider);
    if (was.auth !== "signin" || offer === undefined || !offer.auth.includes("signin")) return answer(400, { error: `${was.name}'s provider, ${was.provider}, has no sign-in.` });
    const held = previewSignIns.get(was.provider) ?? { signedIn: was.signedIn === true, until: null, flow: null, ended: null, polls: 0 };
    if (at[2] === "/signin" && request.method === "GET") {
      // A device-code flow completes after a couple of polls in the preview.
      if (held.flow !== null && was.provider === "openai-codex") {
        held.polls += 1;
        if (held.polls >= 2) {
          held.signedIn = true;
          held.until = Date.now() + 3_600_000;
          held.flow = null;
          held.ended = null;
          connections = connections.map((c) => (c.provider === was.provider && c.auth === "signin" ? { ...c, signedIn: true } : c));
        }
        previewSignIns.set(was.provider, held);
      }
      return answer(200, { provider: was.provider, signedIn: held.signedIn, until: held.until, flow: held.flow, ended: held.ended });
    }
    if (at[2] === "/signin" && request.method === "POST") {
      const flow = `preview-flow-${++madeFlows}`;
      previewSignIns.set(was.provider, { ...held, flow, ended: null, polls: 0 });
      if (was.provider === "openai-codex") {
        return answer(200, { flow, url: "https://provider.example/device", paste: null, code: "WREN-4242", note: "Open the address, sign in, and enter this code there: WREN-4242. Nothing is pasted here: the sign-in finishes by itself." });
      }
      return answer(200, { flow, url: "https://provider.example/sign-in", paste: "code", note: "Open the address, sign in, then paste here the code it shows you." });
    }
    if (at[2] === "/signin/finish" && request.method === "POST") {
      const next = { signedIn: true, until: Date.now() + 3_600_000, flow: null, ended: null, polls: 0 };
      previewSignIns.set(was.provider, next);
      connections = connections.map((c) => (c.provider === was.provider && c.auth === "signin" ? { ...c, signedIn: true } : c));
      return answer(200, { provider: was.provider, signedIn: true, until: next.until, flow: null, ended: null });
    }
    if (at[2] === "/signin/cancel" && request.method === "POST") {
      previewSignIns.set(was.provider, { ...held, flow: null, ended: "The sign-in was cancelled." });
      return new Response(null, { status: 204 });
    }
    if (at[2] === "/signin" && request.method === "DELETE") {
      previewSignIns.set(was.provider, { signedIn: false, until: null, flow: null, ended: null, polls: 0 });
      connections = connections.map((c) => (c.provider === was.provider && c.auth === "signin" ? { ...c, signedIn: false } : c));
      return new Response(null, { status: 204 });
    }
  }
  if (at[2] === "/models" && was !== undefined && request.method === "GET") {
    return answer(200, { connection: was.id, models: [] });
  }
  if (at[2] === "/test" && was !== undefined && request.method === "POST") {
    if (was.auth === "key" && was.key?.set !== true) return answer(200, { ok: false, ms: 96, error: "401: no key was given for this connection.", limits: null });
    const model = was.model === undefined ? "the provider's own" : (ANSWERS_AS[was.model] ?? was.model);
    return answer(200, { ok: true, ms: 640, model, limits: shown({ ...was, model }).limitsInForce });
  }
  if (at[2] === "/default" && request.method === "PUT") {
    connections = connections.map((c) => ({ ...c, default: c.id === id }));
    return new Response(null, { status: 204 });
  }
  if (id !== null && request.method === "DELETE") {
    connections = connections.filter((c) => c.id !== id);
    return new Response(null, { status: 204 });
  }
  if ((id === null && request.method === "POST") || (id !== null && request.method === "PUT")) {
    const body = (await request.json().catch(() => null)) as SaveConnection | null;
    const input = body?.connection;
    if (body === null || input === undefined || typeof input.name !== "string" || input.name.trim() === "") return answer(400, { error: "A connection needs a name." });
    const offer = PROVIDERS.find((p) => p.id === input.provider);
    if (offer !== undefined && input.auth === "key") {
      for (const setting of offer.settings) {
        if (!input.settings?.[setting.name]?.trim()) return answer(400, { error: `Give the ${setting.label}: ${offer.name} connections need it.` });
      }
    }
    const keySet = body.key === undefined ? (was?.key?.set ?? false) : body.key !== null;
    const view: ConnectionView = {
      id: id ?? `c-${++madeConnections}`,
      name: input.name,
      provider: input.provider,
      auth: input.auth,
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
      ...(input.api ? { api: input.api } : {}),
      ...(input.settings && Object.keys(input.settings).length > 0 ? { settings: input.settings } : {}),
      ...(input.limits ? { limits: input.limits } : {}),
      default: was?.default ?? connections.length === 0,
      key: input.auth === "key" ? { set: keySet, waiting: false } : null,
      ...(input.auth === "signin" ? { signedIn: false } : {}),
    };
    connections = was === undefined ? [...connections, view] : connections.map((c) => (c.id === id ? view : c));
    return answer(200, shown(view));
  }
  return answer(405, { error: `RPE has no ${request.method} ${path}.` });
}

/** The stand-in's answer to a request under `/api/v1/`, or undefined when it became the live socket. */
export function rpeAnswer(request: Request, server: Server<PreviewSocket>): Response | undefined | Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === "/api/v1/status") return answer(200, { name: "rpe", version: "preview" });
  if (path === PROOF_PATH) return sha256Hex("rpp_preview").then(hash => proofOf(hash, url.searchParams.get("nonce") ?? "")).then(proof => answer(200, { proof }));
  if (path === "/api/v1/rph/chord-ws") {
    const link = previewLink();
    if (server.upgrade(request, { data: { follows: new Set<string>(), link }, headers: { "Sec-WebSocket-Protocol": "rpe.chord" } })) return;
    link.close();
    return answer(426, {});
  }
  if (path === "/api/v1/live") {
    if (server.upgrade(request, { data: { follows: new Set<string>() }, headers: { "Sec-WebSocket-Protocol": "rpe.live" } })) return undefined;
    return answer(426, { error: "This is the live socket: open it as a WebSocket." });
  }
  const credential = /^Bearer\s+\S+/i.test(request.headers.get("authorization") ?? "");
  if (!credential) return answer(401, { error: "This needs a page token or the web UI's token." });
  if (path === "/api/v1/status/extension") return answer(200, standing);
  if (path.startsWith("/api/v1/connections")) return connectionsAnswer(request, path);
  if (path.startsWith("/api/v1/rph/")) return rphAnswer(request, url, sendOn);
  const part = /^\/api\/v1\/chats\/[^/]+\/gm\/parts\/([^/]+)$/.exec(path);
  if (part && request.method === "GET") return gmAnswer(url, decodeURIComponent(part[1]!));
  if (path.endsWith("/activity")) return answer(200, {
    asOf: new Date().toISOString(), active: [], runs: [], more: false,
  });
  if (path.endsWith("/perceptions")) return answer(200, { chat: path.split("/")[4], turns: [
    { turn: "turn-31", people: [{ name: "Moira", perceptions: ["bell", "rope"] }, { name: "Ash", perceptions: ["bell"] }] },
  ] });
  if (path.endsWith("/places/quay")) return answer(200, {
    id: "quay", name: "Calder Quay", features: { fixtures: [
      { name: "Signal bell", at: [1, 1] }, { name: "Pier", at: [2, 1] }, { name: "Ferry berth", at: [3, 1] },
    ] }, here: [
      { kind: "person", name: "Moira", square: [2, 2], zone: "Pier" },
      { kind: "person", name: "Ash", square: [1, 2], zone: "Bell tower" },
    ],
  });
  if (path.endsWith("/ledger")) {
    const [, , , , chat, , turn] = path.split("/").map(decodeURIComponent);
    const detail = detailOf(chat!, turn!, 1);
    if (!detail) return answer(404, { error: "No turn recorded." });
    const writerWords = "The wind had changed. Moira ran a finger down the page and stopped at the line where the ink had bled into the binding.";
    const releasedAt = detail.timings.released;
    return answer(200, {
      chat: chat!, turn: turn!, state: releasedAt ? "settled" : "open", releasedAt, usage: detail.usage,
      message: { kind: detail.kind, text: "Ash asks Moira why the light went out.", workflow: "Scene",
        id: detail.message, whole: false, target: null, swipe: null, speaker: "Ash", feedback: null, received: detail.timings.received },
      outline: { window: "outline", locked: true, present: true, beats: [
        { part: "bell", order: 1, firstLine: "Moira hears the second bell and opens the log.", mode: null,
          weighty: false, people: ["Moira"], locked: true, version: 1, hour: null, spot: null },
      ] },
      trials: [{ name: "Read the tide", who: "GM", status: "kept", at: null, for: null, table: true,
        draws: [{ op: "roll", what: "Observation", result: "17 against 14" }] }],
      parts: [{ order: 1, part: "opening", beats: ["bell"], by: null, playedForUser: null,
        releasedAt, writerWords, length: writerWords.length }],
      wholeFiles: [], engineOff: false, pieces: [], said: [], saidToPeople: [], hours: [], spots: [],
      owed: [], objections: [], promises: [], improvised: [], landedOtherwise: [], overwrittenLater: [], faults: [], names: {},
    } satisfies TurnLedgerReply);
  }
  if (path.endsWith("/evidence")) return answer(200, { message: "Harbor notes", items: [
    { type: "observation", id: "calder-quay", rev: "14" }, { type: "note", id: "harbor-log", rev: "7" },
  ] });
  if (path.endsWith("/sessions/standing")) return answer(200, { sessions: [
    { key: "author", definition: "author", role: "author", displayName: "Author", session: "author",
      state: "idle", atWork: false, tokens: 1920, tellTokens: null, largest: [], lastTidyAt: null, waiting: { words: 0, payloads: 0 } },
  ] });
  if (path.endsWith("/sessions/housekeeping")) return answer(200, {
    totalSessions: 1, totalTokens: 1920, afterUpdate: false, askEstimate: { calls: 1, tokens: 1920 }, sessions: [],
  });
  if (path.endsWith("/sessions/measurements")) return answer(200, { items: [], next: null });
  if (path.endsWith("/jobs/switches")) return answer(200, { off: false, held: false, limits: [] });
  if (path.endsWith("/given")) return answer(200, { definitions: [], turn: null });
  if (path.endsWith("/agents")) return answer(200, { chat: url.searchParams.get("chat"), agents: [] });
  if (path.startsWith("/api/v1/jobs/") && (path.endsWith("/changes") || path.endsWith("/told"))) return answer(200, {
    job: path.split("/")[4], changes: [], told: { gapChecks: [], consents: [], rules: [], attachments: [], dropped: [] },
  });
  if (path.endsWith("/sessions")) return answer(200, { items: [], next: null });
  if (path.startsWith("/api/v1/files") || path.startsWith("/api/v1/suggestions") || path.startsWith("/api/v1/storage")) return treeAnswer(request, url).then((got) => got ?? answer(404, { error: `RPE has no ${request.method} ${path}.` }));
  if (path === "/api/v1/settings") return settingsAnswer(request, url);
  if (path === "/api/v1/migration") return migrationAnswer(request);
  const records = recordsAnswer(request, url, (chat) => ({ going: playing.get(chat)?.done === false, latest: UNPLAYED.has(chat) ? null : (playing.get(chat)?.run ?? RUN) }));
  if (records !== null) return records;
  if (path === "/api/v1/chats") return answer(200, { chats: CHATS.chats.map((c) => ({ ...c, running: playing.get(c.id)?.done === false })) });
  const state = /^\/api\/v1\/chats\/([^/]+)\/state$/.exec(path);
  if (state !== null) return playAnswer(request, decodeURIComponent(state[1] as string));
  const turns = /^\/api\/v1\/chats\/([^/]+)\/turns$/.exec(path);
  if (turns !== null && request.method === "GET") {
    const chat = decodeURIComponent(turns[1] as string);
    if (UNPLAYED.has(chat)) return answer(200, { turns: [], more: false });
    const p = playing.get(chat);
    const latest = p === undefined ? turnOf(RECORDED, { run: RUN, chat, received: T0 - INTAKE_MS }) : playedTurn(p);
    // The turn played last tells of its use as its row does: the job it started, and what its kept calls weigh.
    const all = [...(p === undefined || p.events.length > 0 ? [withUse(summaryOf(latest), latest)] : []), ...EARLIER];
    const limit = Number(url.searchParams.get("limit") ?? all.length);
    return answer(200, { turns: all.slice(0, limit), more: limit < all.length });
  }
  const world = /^\/api\/v1\/chats\/([^/]+)\/world$/.exec(path);
  if (world !== null && request.method === "GET") {
    const chat = decodeURIComponent(world[1] as string);
    const at = url.searchParams.get("at") ?? "world";
    const values = url.searchParams.get("values") ?? "own";
    if (values !== "none" && values !== "own" && values !== "all") return answer(400, { error: "values is one of none, own, all." });
    const found = worldAt(at, Number(url.searchParams.get("depth") ?? 1), values);
    return found === null ? answer(404, { error: `Nothing in the world of chat ${chat} is called ${at}.` }) : answer(200, found);
  }
  const files = /^\/api\/v1\/chats\/([^/]+)\/turns\/([^/]+)\/files(?:\/(.+))?$/.exec(path);
  if (files !== null && request.method === "GET") {
    const chat = decodeURIComponent(files[1] as string);
    const turn = decodeURIComponent(files[2] as string);
    const detail = detailOf(chat, turn, 1);
    if (detail === null) return answer(404, { error: `Chat ${chat} has no turn ${turn}.` });
    const folder = folderOf(detail);
    if (files[3] === undefined) return answer(200, { files: folderList(folder) });
    const name = files[3].split("/").map(decodeURIComponent).join("/");
    const text = folder.get(name);
    return text === undefined ? answer(404, { error: `Turn ${turn}'s folder has no file ${name}.` }) : answer(200, { name, text });
  }
  // Where a turn's tokens went (the Turn page's section), from the turn as its read answers it; a span of calls and the reading in of older ones (the Usage page).
  const use = /^\/api\/v1\/chats\/([^/]+)\/turns\/([^/]+)\/use$/.exec(path);
  if (use !== null && request.method === "GET") {
    const chat = decodeURIComponent(use[1] as string);
    const turn = decodeURIComponent(use[2] as string);
    const whole = detailOf(chat, turn, 1);
    return whole === null ? answer(404, { error: `Chat ${chat} has no turn ${turn}.` }) : answer(200, turnUse(whole));
  }
  if (path === "/api/v1/usage" && request.method === "GET") {
    const asked = (name: string): number | null => (url.searchParams.has(name) ? Number(url.searchParams.get(name)) : null);
    return answer(200, usageSpan({ turns: asked("turns"), from: asked("from"), to: asked("to") }));
  }
  if (path === "/api/v1/usage/read-in" && request.method === "POST") return answer(200, READ_IN);
  const one = /^\/api\/v1\/chats\/([^/]+)\/turns\/([^/]+)(\/stop)?$/.exec(path);
  if (one !== null) {
    const chat = decodeURIComponent(one[1] as string);
    const turn = decodeURIComponent(one[2] as string);
    if (one[3] !== undefined) return request.method === "POST" ? answer(200, { stopped: stop(chat, turn) }) : answer(405, { error: "Stop takes POST." });
    const detail = detailOf(chat, turn, Number(url.searchParams.get("from") ?? 1));
    // Its use is told of the whole turn, however far on the read begins.
    return detail === null ? answer(404, { error: `RPE has no turn ${turn} in this chat.` }) : answer(200, withUse(detail, detailOf(chat, turn, 1) ?? detail));
  }
  return answer(404, { error: `RPE has no ${request.method} ${path}.` });
}

/** The live socket's handlers: follow and unfollow a chat; following one with no turn playing plays the recorded turn for it. */
export const rpeSockets: WebSocketHandler<PreviewSocket> = {
  open(ws) {
    if (ws.data.link) {
      ws.data.link.onMessage(frame => ws.send(frame));
      ws.data.link.onClose(() => ws.close());
      return;
    }
    sockets.add(ws);
  },
  message(ws, message) {
    if (ws.data.link) return ws.data.link.send(new Uint8Array(Buffer.from(message)));
    let asked: { op?: string; chat?: string };
    try {
      asked = JSON.parse(String(message));
    } catch {
      ws.send(JSON.stringify({ type: "refused", message: "Messages on the live socket are JSON." }));
      return;
    }
    const chat = asked.chat;
    if (typeof chat !== "string" || chat === "") return;
    if (asked.op === "unfollow") {
      ws.data.follows.delete(chat);
      return;
    }
    if (asked.op !== "follow" || ws.data.follows.has(chat)) return;
    ws.data.follows.add(chat);
    ws.send(JSON.stringify({ type: "following", chat, seq: seqs.get(chat) ?? 0 }));
    if (!chat.startsWith("rph-chord:")) play(chat);
  },
  close(ws) {
    ws.data.link?.close();
    sockets.delete(ws);
  },
};
