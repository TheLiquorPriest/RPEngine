// End-to-end rig play across all 7 multi-lane surfaces on the 21 shipped folder definitions
// (zero custom `.agents/` overrides, zero `generalRuns` fallbacks):
//   1. `scene`: Author -> GM -> Narrator -> release -> owed keeper & clerk.
//   2. `production`: Author -> outline -> Director -> referee -> `play/quay` -> `@character` -> `perceive` -> Narrator -> release -> owed keeper & clerk.
//   3. `ruling`: pure 0-write OOC ruling opens zero owed items (`led.owed === []`, `led.state === "settled"`, zero keeper/clerk wakes).
//   4. `line` + multi-span `window` `let_go` across `toolResult` boundaries: standing Author inspects window on turn 2, lets go of multi-entry items from turn 1, and continues with zero record/work mismatch.
//   5. `swipe` fork: `play_carry` + post-fork `say(wait: true)` to `@gm` + async helper `delegate(wait: false)` + `listen({ until })` resolving cleanly without deadlock.
//   6. `turn.onNextMessage: "ask"` -> Go on interrupt keeping partial keeper write, passing turn 1 owed state into turn 2 `turn:start`, oldest-first `turn:owed` closing both turns, plus `POST /stop` on an active owed piece with zero post-stop `@author` wakes.
//   7a. Mid-turn standing-lead graceful restart + `/halted` (`cause: "restart"`) + `/go-on` resume with zero `Session is closed` errors.
//   7b. `402: Insufficient Balance` credit error during `@clerk` owed stretch handled passively with `owed_failed` notice and zero `@author` failure-notice wake ping-pong.
// Every name is invented.

import type { PaneAttestations, PaneCatalog, PaneRange, PaneRevisions, PaneSelection, PaneWindowPage } from "../../src/shared/panes";
import { Database } from "bun:sqlite";
import { describe, expect, spyOn, test } from "bun:test";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { CreateHarnessOptions } from "rp-harness";
import type { JsonObject } from "rp-harness/contract";
import { type Answer, gate, type RecordedRequest, rigModels, scriptedModel } from "rp-harness/testing/rig";
import { EXTENSION_IDENTIFIER, readRegistration, REGISTRATION_FILE } from "../../src/adapter/lumiverse/pipe-wire";
import { LumiverseSession } from "../../src/adapter/lumiverse/session";
import { dataPaths, openApp, SecretsFile } from "../../src/app";
import { compose } from "../../src/app/compose";
import { configOf, prepareDataFolder } from "../../src/app/config";
import { addCharacter, CastRecord, pinCasting } from "../../src/cast";
import { sliceOf as castSliceOf } from "../../src/cast/fold";
import { writeBase } from "../../src/cast/record";
import { castAt } from "../../src/cast/path";
import { contentId } from "../../src/engine/ledger/path";
import { startExtension } from "../../src/ext/start";
import type { ApiRoutes, HousekeepingPreviewReply } from "../../src/shared/api";
import type { BoardRead } from "../../src/shared/board";
import { hashJson } from "../../src/shared/hash";
import { storySliceOf } from "../../src/story/fold";
import { StoryRecord } from "../../src/story/record";
import { storyAt } from "../../src/story/path";
import { CHATS_FOLDER, TreeChats, turnFolderName } from "../../src/tree";
import { leadChoice } from "../../src/turn/authority/lead-issuer";
import { digest } from "../../src/turn/evidence/scope";
import type { CorrectionImpact } from "../../src/turn/evidence-routes";
import { SESSION_DATABASE } from "../../src/tree/session-database";
import { REAL_CLOCK } from "../ext/rig";
import { world } from "../iface/rig";
import { StandInDb } from "../standin/db";
import { LumiverseServer } from "../standin/http";
import { ADMIN, installRpe } from "../standin/install";
import { StandIn } from "../standin/lumiverse";
import { AUTHOR_WINDOW, CHARACTER, CHAT, CONNECTION, GREETING, type Logged, openTurnBed, playsWorld, PRESET, replying, settledTurn, type TurnBed, type TurnBedOptions, USER } from "./bed";

async function runWithBed(run: (bed: (options: TurnBedOptions) => Promise<TurnBed>) => Promise<void>): Promise<void> {
  const owned: TurnBed[] = [];
  const bed = async (options: TurnBedOptions): Promise<TurnBed> => {
    const b = await openTurnBed(options);
    owned.push(b);
    return b;
  };
  try {
    await run(bed);
  } finally {
    for (const b of owned.splice(0).reverse()) await b.close();
  }
}

type ReplyValue = Exclude<Answer, Function>;
const call = (name: string, args: JsonObject, id: string): ReplyValue => ({ pieces: [{ call: name, args, id }] });
const words = (text: string): ReplyValue => ({ pieces: [{ text }] });
const reqText = (request: unknown): string => JSON.stringify(request).replaceAll("\\n", "\n");
const routeAnswers = (fn: (req: Parameters<Extract<Answer, Function>>[0]) => Answer, count = 48): Answer[] => {
  // The scripted Author now makes the same four contract calls for every
  // scene or production. Other speakers proceed on their own requests.
  const plans = new Map<string, Answer[]>();
  return Array.from({ length: count }, (): Answer => async (req, callInfo) => {
    const from = req.messages.findLastIndex(m => m.role === "assistant");
    const result = req.messages.slice(from + 1).find(m => m.role === "toolResult" && plans.has(m.toolCallId));
    const plan = result?.role === "toolResult" ? plans.get(result.toolCallId) : undefined;
    if (plan && result?.role === "toolResult") {
      plans.delete(result.toolCallId);
      expect(result.isError).toBeFalse();
      if (result.toolName === "workflow") {
        const next = fn(req);
        // A provider deliberately held for Stop must stay at that call.
        if (typeof next !== "function" && next.pieces.some(p => "hold" in p)) return next;
        plan.push(next);
      }
    }
    const out = plan?.shift() ?? fn(req);
    const answer = typeof out === "function" ? await out(req, callInfo) : out;
    for (const piece of answer.pieces) {
      if (!("call" in piece) || !piece.id) continue;
      const name = piece.args?.name;
      if (piece.call === "workflow" && (name === "scene" || name === "production"))
        plans.set(piece.id, sceneSteps(true, name).slice(1, -1));
      else if (plan?.length && ["bindings", "create", "lock", "bind"].includes(piece.id)) plans.set(piece.id, plan);
    }
    return answer;
  });
};

function toolResultsOf(request: RecordedRequest | undefined): { tool: string; error: boolean; text: string }[] {
  const messages = request?.messages ?? [];
  const from = messages.findLastIndex((m) => m.role === "assistant");
  return messages.slice(from + 1).flatMap((m) =>
    m.role === "toolResult"
      ? [{ tool: m.toolName, error: m.isError, text: m.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n") }]
      : [],
  );
}

// Only the request and returned tool results feed the next call. The
// application verifies placement independently of this scripted provider.
function sceneSteps(local = false, workflow = "scene"): Answer[] {
  let resolved: { workflow: JsonObject; definitions: { definition: JsonObject }[]; contractDigest: string };
  let created: { rev: string; digest: string; parts: JsonObject[]; definition: JsonObject };
  let pending: string;
  let artifact: string;
  let role: string;
  let use: string;
  let refs: JsonObject[];
  function result(req: RecordedRequest, id: string) {
    const msg = req.messages.findLast(m => m.role === "toolResult" && m.toolCallId === id);
    if (msg?.role !== "toolResult" || msg.content[0]?.type !== "text") throw Error(id);
    expect(msg.toolName).toBe("tool_use");
    expect(msg.isError).toBeFalse();
    const text = msg.content[0].text;
    return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  }
  return [
    req => {
      const input = req.messages.flatMap(m => m.role !== "user" ? [] :
        typeof m.content === "string" ? [m.content] : m.content.flatMap(c => c.type === "text" ? [c.text] : [])).join("\n");
      expect(input).toContain("A Ω");
      refs = input.split("\n").filter(line => line.startsWith("{") && line.includes('"space":')).map(line => JSON.parse(line));
      if (!local) expect(refs.map(r => r.kind)).toEqual(["place", "session", "person"]);
      for (const ref of refs) expect(Object.keys(ref).sort()).toEqual(["digest", "id", "kind", "rev", "space"]);
      return call("workflow", { name: workflow, phase: "plan" }, "choice");
    },
    (): ReplyValue => ({ pieces: [
      { call: "tool_search", args: { words: "contract_check artifact_create artifact_lock artifact_bind" }, id: "search" },
      { call: "tool_use", args: { name: "contract_check", args: { mode: "resolve", name: workflow } }, id: "resolve" },
      { call: "tool_use", args: { name: "contract_check", args: { mode: "bindings", limit: 1 } }, id: "bindings" },
    ] }),
    req => {
      resolved = result(req, "resolve");
      const book = result(req, "bindings");
      expect(book.items[0]).toMatchObject({ state: "pending", workflow: resolved.workflow, use: { id: "anchor" } });
      pending = book.bindingRev;
      const selected = book.items[0].use;
      artifact = selected.window;
      role = selected.role;
      use = selected.id;
      const [place, teller, who] = local ? [resolved.workflow, resolved.workflow, resolved.workflow] : refs;
      if (!place || !teller || !who || !artifact || !role) throw Error("missing");
      const beat = { mode: "told", people: [who], place, teller };
      return call("tool_use", { name: "artifact_create", args: { artifact, definition: resolved.definitions[0]!.definition, parts: [
        { key: "end", value: "C", sources: [place] },
        { key: "b01", value: { ...beat, purpose: "A", carries: "B" }, sources: [who] },
        { key: "b02", value: { ...beat, purpose: "B", carries: "C", depends: ["b01"] }, sources: [who] },
      ] } }, "create");
    },
    req => {
      created = result(req, "create").revision;
      expect(created.rev).toBeTruthy();
      expect(created.digest).toBeTruthy();
      expect(created.parts.map(p => p.part)).toEqual(["end", "b01", "b02"]);
      return call("tool_use", { name: "artifact_lock", args: { artifact, definition: created.definition,
        expectedRev: created.rev, parts: created.parts, role } }, "lock");
    },
    req => {
      expect(result(req, "lock").attestation).toMatchObject({ kind: "lock", artifact: { rev: created.rev, digest: created.digest } });
      return call("tool_use", { name: "artifact_bind", args: { artifact, definition: created.definition,
        expectedRev: created.rev, digest: created.digest, bindingRev: pending, workflow: resolved.workflow,
        contractDigest: resolved.contractDigest, use } }, "bind");
    },
    req => {
      const row = result(req, "bind").affected[0];
      expect(row).toMatchObject({ state: "bound", artifact: { rev: created.rev, digest: created.digest } });
      expect(row.rev).not.toBe(pending);
      return call("workflow", { phase: "tell" }, "tell");
    },
  ];
}

test("ordinary composer runs twice with board steering and a locked outline", () => runWithBed(async bed => {
  const b = await bed({ allRules: true, answers: [] });
  await playsWorld(b, world());
  const path = `/api/v1/chats/${CHAT}`;
  const board = async () => {
    const result = await b.page<BoardRead>("GET", path + "/board");
    expect(result.status).toBe(200);
    return result.body;
  };
  const generate = () => b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  const gate = b.model.gate();
  b.model.add({ pieces: [{ hold: gate }, { call: "workflow", args: { name: "line" }, id: "line" }] }, replying("The bell rings."));
  b.host.send(CHAT, "I pull the bell rope.");
  const first = generate();
  try {
    await b.model.received(1);
    for (const action of ["pause", "resume"]) {
      const snapshot = await board();
      const choice = snapshot.choices?.find(c => c.kind === "agent");
      expect(choice?.press.run).toBeTruthy();
      const { run, chat, turn, epoch, rev, generation } = choice!.press;
      const target = snapshot.runs.find(v => v.run === run)!;
      const press = { run, chat, turn, epoch, rev, generation, attempt: target.path.attempt, op: crypto.randomUUID() };
      const url = `/api/v1/runs/${run}/${action}`;
      expect((await b.page("POST", url, { press: { ...press, rev: "old" } })).status).toBe(409);
      expect((await b.page("POST", url, { press })).body).toMatchObject({ done: true });
    }
  } finally { gate.open(); }
  const one = await first;
  expect(one.error).toBeNull();
  await settledTurn(b, one.generationId!);
  b.model.add(...sceneSteps(true), replying("Two more bells answer."));
  b.host.send(CHAT, "A Ω");
  const two = await generate();
  expect(two.error).toBeNull();
  expect(two.reply?.content).toContain("Two more bells answer.");
  const turn = await settledTurn(b, two.generationId!);
  const selected = await b.page<PaneSelection>("GET", path + "/windows");
  expect(selected.status).toBe(200);
  expect(selected.body.location.turn).toBe(turn.id);
  await b.restart();
  await board();
  expect(await b.page<PaneSelection>("GET", path + "/windows")).toEqual(selected);
  const catalog = await b.page<PaneCatalog>("GET", path + "/panes?turn=" + turn.id);
  expect(catalog.status).toBe(200);
  expect(catalog.body.windows).toContain(selected.body.name);
  const query = new URLSearchParams({ ...selected.body.location });
  const revisions = await b.page<PaneRevisions>("GET", "/api/v1/artifacts?" + query);
  expect(revisions.status).toBe(200);
  expect(revisions.body.items[0]?.parts.map(p => p.part)).toEqual(["end", "b01", "b02"]);
  query.delete("chat");
  const window = path + "/windows/" + encodeURIComponent(selected.body.name);
  const page = await b.page<PaneWindowPage>("GET", window + "?" + query + "&revision=" + selected.body.revision + "&section=parts");
  expect(page.status).toBe(200);
  expect(page.body.items[1]).toMatchObject({ name: "b01", detail: revisions.body.items[0]!.parts[1] });
  const evidence = await b.page<{ message: string }>("GET", path + "/evidence");
  expect(evidence.body.message).toBe(two.messageId!);
}), 30_000);

for (const mode of ["release", "replacement", "withdraw", "sign out", "scene", "missing", "selected", "withdraw read"]) test("installed composer depth with standing Author " + mode, () => runWithBed(async bed => {
  let reply = "";
  let ended: number | undefined;
  const scene = mode === "scene" || mode === "missing";
  const choice = scene ? "scene" : "line";
  const steps = scene ? sceneSteps() : [call("workflow", { name: choice }, "choice")];
  const b = await bed({ installed: true, allRules: true, answers: [
    ...steps,
    async (req, info) => {
      expect(toolResultsOf(req)[0]).toMatchObject({ tool: "workflow", error: false });
      if (mode === "sign out") ended = (await b.page("POST", "/api/v1/signin/end", {})).status;
      if (mode === "withdraw read") await revoke();
      reply = crypto.randomUUID();
      const next = replying(reply);
      return typeof next === "function" ? next(req, info) : next;
    },
  ] });
  // Configure the real Assistant through the Agents page. The shipped
  // session read right stays independent of holding the named tool.
  const key = "/api/v1/agents/assistant/key";
  async function hold() {
    expect((await b.page("PUT", key, {
      level: "global", file: "tools", key: "tools.correction_preview", value: "held",
    })).status).toBe(200);
  }
  async function revoke() {
    expect((await b.page("PUT", key, {
      level: "global", file: "permissions", key: "sessions.read", value: "no",
    })).status).toBe(200);
  }
  const eligible = mode === "selected" || mode === "withdraw read";
  if (eligible || mode === "replacement") await hold();
  if (mode === "replacement") await revoke();
  const evidence = `/api/v1/chats/${CHAT}/evidence`;
  type Choices = { message: string; items: { id: string; rev: string; type: string }[] };
  const replacement = mode === "replacement" ? crypto.randomUUID() : undefined;
  if (replacement) b.host.regexScripts = [{ find: "^.+$", replace: replacement }];
  let beforeSave: number | undefined;
  if (mode === "release") {
    const origin = new URL(b.listening.url).origin;
    const pass = b.host.servers.get(origin)!;
    b.host.servers.set(origin, async request => {
      const response = await pass(request);
      if (new URL(request.url).pathname.endsWith("/chat/completions")) {
        // Hold only the external consumer, after the complete stream and
        // before the adapter saves it or sends generation-ended.
        await response.clone().text();
        beforeSave = (await b.page("GET", evidence)).status;
      }
      return response;
    });
  }
  const depth = await b.page<{ request: { id: string } }>("POST", `/api/v1/chats/${CHAT}/requests`, { kind: "depth", choice });
  expect(depth.status).toBe(200);
  if (mode === "scene") {
    const started = await b.page<{ answer: string }>("POST", "/api/v1/worlds/import", { file: world() });
    expect(started.status).toBe(202);
    const imported = await b.until("import", async () => {
      const result = await b.page<{ world: { id: string } }>("GET", "/api/v1/answers/" + started.body.answer);
      return result.status === 202 ? undefined : result;
    });
    expect(imported.status).toBe(200);
    const attached = await b.page("POST", `/api/v1/worlds/${imported.body.world.id}/attach`, { chat: CHAT });
    expect(attached.body).toMatchObject({ attached: true });
  }
  if (mode === "withdraw") {
    const removed = await b.page("DELETE", `/api/v1/chats/${CHAT}/requests/${depth.body.request.id}`);
    expect(removed.body).toEqual({ withdrawn: true });
  }
  b.host.send(CHAT, scene ? "A Ω" : "A");
  const result = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  if (mode === "withdraw" || mode === "missing") {
    expect(result.error).not.toBeNull();
    expect(b.requests).toHaveLength(0);
    expect(b.model.requests).toHaveLength(0);
    return;
  }
  expect(reply).not.toBe("");
  expect(b.requests).toHaveLength(1);
  expect(b.requests[0]?.lead).toBe("author");
  expect(toolResultsOf(b.model.requests[1])[0]).toMatchObject({ tool: "workflow", error: false });
  const scope = b.requests[0].scope;
  const shown = () => b.host.chats.get(CHAT)?.messages.filter(m => m.content === (replacement ?? reply)).length;
  if (mode === "sign out") {
    expect(ended).toBe(204);
    expect(result.error).not.toBeNull();
    expect(JSON.stringify(result)).not.toContain(reply);
    expect(shown()).toBe(0);
    expect(b.turns.playOwner?.status(scope)).toBeUndefined();
    return;
  }
  expect(result.error).toBeNull();
  if (mode === "release") expect(beforeSave).toBe(404);
  expect(result.reply?.content).toBe(reply);
  const turn = await settledTurn(b, result.generationId!);
  expect(b.turns.runs.byGeneration(USER, result.generationId!)).toMatchObject({ reply, turn: turn.id });
  expect(b.turns.playOwner?.status(scope)).toBe("enqueued");
  expect(shown()).toBe(1);
  expect(b.model.requests).toHaveLength(steps.length + 1);
  if (scene) expect(b.host.chats.get(CHAT)?.messages.find(m => m.id === result.messageId)?.content).toBe(reply);
  expect(b.turns.runs.byGeneration(USER, result.generationId!)?.status).toBe("released");
  const list = await b.page<Choices>("GET", evidence);
  expect(list.status).toBe(200);
  expect(list.body.message).toBe(result.messageId!);
  expect(list.body.items.map(r => r.type)).toEqual(["input", "release", "saved"]);
  const [, release, saved] = list.body.items;
  const impact = `${evidence}/${release.id}/impact?rev=${release.rev}`;
  expect((await b.page("GET", impact.replace(CHAT, "other"))).status).toBe(404);
  expect((await b.page("GET", impact.replace(release.rev, saved.rev))).status).toBe(404);
  const panes = "/api/v1/chats/" + CHAT + "/windows";
  const original = scene && await b.page<PaneSelection>("GET", panes);
  await b.restart();
  expect(b.turns.runs.byGeneration(USER, result.generationId!)).toMatchObject({ reply, turn: turn.id });
  expect(b.turns.playOwner?.status(scope)).toBe("enqueued");
  expect(shown()).toBe(1);
  expect(b.model.requests).toHaveLength(steps.length + 1);
  if (scene) expect(b.host.chats.get(CHAT)?.messages.find(m => m.id === result.messageId)?.content).toBe(reply);
  expect(await b.page<Choices>("GET", evidence)).toEqual(list);
  const preview = await b.page<{ items: CorrectionImpact[] }>("GET", impact);
  expect(preview.status).toBe(200);
  expect(preview.body.items[0]).toMatchObject({ coverageUnknown: true,
    source: { type: "release", ref: { id: release.id, rev: release.rev } },
    edges: [
      { related: { type: "saved", ref: { id: saved.id, rev: saved.rev } },
        relation: replacement ? "replacement" : "use", strength: replacement ? "unknown" : "direct" },
      { related: { type: "input" }, relation: "use" },
    ] });
  const run = b.turns.runs.byGeneration(USER, result.generationId!)!;
  expect(run.traceRun).toBeTruthy();
  const receipt = b.app.db.query<{ root: number; actor: number; key: string }, string[]>(`
    SELECT json_extract(value,'$.body.bound.session.conversation') AS root,
      json_extract(value,'$.body.bound.session.standing.conversation') AS actor,
      json_extract(value,'$.body.bound.session.standing.key') AS key
    FROM kv WHERE user=? AND key=?`).get(USER, "turn.lead." + digest([USER, turn.id]))!;
  expect(receipt.key).toBe("author");
  expect(receipt.actor).toBeGreaterThan(0);
  expect(receipt.actor).not.toBe(receipt.root);
  const revision = b.app.db.query<{ body: string }, string[]>(
    "SELECT body FROM evidence_revision WHERE user=? AND origin=? AND rev=?");
  for (const item of [release, saved]) {
    const row = JSON.parse(revision.get(USER, item.id, item.rev)!.body);
    const bytes = item === saved && replacement ? replacement : reply;
    expect(row.material.source.digest).toBe(new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
    expect(row.producer).toMatchObject({ assignment: depth.body.request.id, session: scope.session,
      run: run.traceRun, conversation: String(receipt.actor) });
    expect(row.basis.scope.turn).toBe(scope.turn);
    expect(row.audience).toHaveLength(eligible ? 2 : 1);
    expect(JSON.stringify(preview.body)).not.toContain(bytes);
  }
  if (scene) {
    const root = panes;
    const selected = await b.page<PaneSelection>("GET", root);
    expect(selected.status).toBe(200);
    if (!original) throw Error("missing the original window selection");
    expect(selected).toEqual(original);
    const { name, revision, location } = selected.body;
    expect(location).toMatchObject({ chat: CHAT, turn: turn.id, session: scope.session });
    const window = root + "/" + encodeURIComponent(name);
    const query = new URLSearchParams({ ...location });
    const artifacts = "/api/v1/artifacts";
    const heads = await b.page<PaneRevisions>("GET", artifacts + "?" + query);
    expect(heads.status).toBe(200);
    expect(heads.body.items).toHaveLength(1);
    const row = heads.body.items[0]!;
    expect(row.artifact).toBe(name);
    expect(row.parts.map(p => p.part)).toEqual(["end", "b01", "b02"]);
    expect(row).not.toHaveProperty("basis");
    const artifact = artifacts + "/" + encodeURIComponent(row.artifact);
    const version = artifact + "/revisions/" + encodeURIComponent(row.rev);
    const history = await b.page<PaneRevisions>("GET", artifact + "/history?" + query);
    expect(history.body.items).toEqual([row]);
    const lock = await b.page<PaneAttestations>("GET", version + "/attestations?" + query + "&digest=" + row.contentDigest);
    expect(lock.body.items[0]).toMatchObject({ kind: "lock", artifact: { rev: row.rev, digest: row.contentDigest } });
    const part = await b.page<PaneRange>("GET", version + "?" + query + "&part=b01&from=0&to=2048");
    expect(part.status).toBe(200);
    expect(JSON.parse(part.body.text!)).toMatchObject({ purpose: "A", carries: "B" });
    query.delete("chat");
    const cut = window + "?" + query + "&revision=" + revision;
    const parts = await b.page<PaneWindowPage>("GET", cut + "&section=parts");
    expect(parts.status).toBe(200);
    const beat = parts.body.items.find(item => item.section === "parts" && item.name === "b01");
    if (beat?.section !== "parts") throw Error("b01");
    expect(beat.detail).toEqual(row.parts[1]!);
    const field = window + "/range?" + query + "&revision=" + revision + "&" + new URLSearchParams({ id: beat.detail.id, kind: beat.detail.kind, rev: beat.detail.rev, digest: beat.detail.digest, part: beat.name }) + "&from=0&to=2048";
    expect((await b.page<PaneRange>("GET", field)).body.text).toBe(part.body.text);
    const locks = await b.page<PaneWindowPage>("GET", cut + "&section=locks");
    expect(locks.body.items[0]).toMatchObject({ section: "locks", at: lock.body.items[0]!.at });
    expect((await b.page("GET", field.replace(beat.detail.digest, "other"))).status).toBe(404);
    expect((await b.page("GET", field.replace(location.epoch, "other"))).status).toBe(404);
    expect((await b.page("GET", root.replace(CHAT, "other"))).status).toBe(404);
    expect((await b.page("GET", cut.replace(revision, "other") + "&section=parts")).status).toBe(404);
    expect((await b.page("POST", "/api/v1/signin/end", {})).status).toBe(204);
    expect((await b.page("GET", field)).status).not.toBe(200);
  }
  if (!replacement && !scene) {
    // Holding it later cannot add an audience to an earlier assignment.
    if (mode === "release") await hold();
    b.model.add(words("A"));
    const opened = await b.page<{ talk: { id: string } }>("POST", "/api/v1/talks", { chat: CHAT, message: "A" });
    expect(opened.status).toBe(200);
    const thread = "/api/v1/talks/" + opened.body.talk.id;
    await b.model.received(3);
    // The answer can be visible before the signed operation has closed.
    await b.until("the opening post to settle", async () => (await b.app.builds.busy()) === 0);
    const authorizations = b.app.db.query("SELECT state FROM talk_authorization WHERE user=? LIMIT 3");
    expect(authorizations.all(USER)).toEqual([{ state: "closed" }]);
    const page = await b.page<{ talk: { run: string | null }; entries: { kind: string }[] }>("GET", thread);
    expect(page.status).toBe(200);
    expect(page.body.talk.run).toBeNull();
    expect(page.body.entries.some(e => e.kind === "agent")).toBeTrue();
    expect(b.model.requests).toHaveLength(3);
    const selection = { id: release.id, rev: release.rev };
    const send = (correction = selection) => b.page("POST", thread + "/messages", { message: "B", correction });
    const privateValues = [reply, run.traceRun!, turn.id, ...list.body.items.flatMap(r => [r.id, r.rev])];
    if (mode === "selected") {
      expect((await send({ ...selection, rev: saved.rev })).status).toBe(404);
      expect(authorizations.all(USER)).toEqual([{ state: "closed" }]);
      expect(b.model.requests).toHaveLength(3);
      const reader = b.app.hooks.assistant.correctionPreview!()!;
      const selected = reader.selected.bind(reader);
      let repeat: unknown, explicit: unknown;
      const lookup = spyOn(reader, "selected").mockImplementation(async (caller, chat, signal) => {
        const answer = await selected(caller, chat, signal);
        repeat = await selected(caller, chat, signal);
        explicit = await reader.read(caller, chat, { ref: release.id, rev: release.rev }, signal);
        return answer;
      });
      try {
        b.model.add(call("correction_preview", { selected: true }, "preview"), words("C"));
        expect((await send()).status).toBe(202);
        await b.until("the selected read to settle", async () => (await b.app.builds.busy()) === 0);
      } finally {
        lookup.mockRestore();
      }
      expect(repeat).toEqual({ code: "correction_unavailable" });
      expect(explicit).toEqual({ code: "correction_unavailable" });
      expect(b.model.requests).toHaveLength(5);
      expect(reqText(b.model.requests[3].messages.at(-1))).toContain('"B"');
      const results = toolResultsOf(b.model.requests[4]);
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({ tool: "correction_preview", error: false });
      const { text } = results[0];
      expect(text).toContain(JSON.stringify({
        source: { type: "release", unavailable: false },
        edges: [
          { direction: "from", type: "saved", unavailable: false, relation: "use", strength: "direct", category: "dependent" },
          { direction: "to", type: "input", unavailable: false, relation: "use", strength: "direct", category: "dependent" },
        ],
        active: 0, owed: 0, coverageUnknown: true, truncated: false, uncertain: true, more: true,
      }));
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(b.app.config.live.boardReadBytes);
      const answered = await b.page<{ entries: { kind: string; tool?: string }[] }>("GET", thread);
      expect(answered.status).toBe(200);
      expect(answered.body.entries.filter(e => e.kind === "user")).toMatchObject([{ text: "A" }, { text: "B" }]);
      expect(answered.body.entries.find(e => e.kind === "tool")).toMatchObject({
        tool: "correction_preview", arguments: { selected: true },
      });
      for (const value of privateValues) {
        expect(reqText(answered.body.entries)).not.toContain(value);
        expect(reqText(b.model.requests.slice(3))).not.toContain(value);
      }
      expect(answered.body.entries.at(-1)?.kind).toBe("agent");
      await revoke();
    }
    const closed = authorizations.all(USER);
    expect(closed).toEqual(mode === "selected" ? [{ state: "closed" }, { state: "closed" }] : [{ state: "closed" }]);
    expect((await send()).status).toBe(404);
    expect(authorizations.all(USER)).toEqual(closed);
    expect(b.model.requests).toHaveLength(mode === "selected" ? 5 : 3);
    if (mode === "selected") {
      b.model.add(words("D"));
      expect((await b.page("POST", thread + "/messages", { message: "C" })).status).toBe(202);
      await b.until("the ordinary post to settle", async () => (await b.app.builds.busy()) === 0);
      expect(b.model.requests).toHaveLength(6);
      const history = b.model.requests[5].messages;
      expect(history.some(m => m.role === "toolResult" && reqText(m).includes("coverageUnknown"))).toBeTrue();
      for (const value of privateValues) expect(reqText(history)).not.toContain(value);
      expect(b.app.db.query("SELECT count(*) AS n FROM talk_authorization WHERE user=? AND invocation IS NOT NULL").get(USER))
        .toEqual({ n: 1 });
    }
    expect(await b.page<Choices>("GET", evidence)).toEqual(list);
  }
}));

async function waitOwedLanded(b: TurnBed, agents: readonly string[], turnId?: string): Promise<void> {
  await b.until(`owed jobs (${agents.join(", ")}) to finish and land`, async () => {
    const list = await b.turns.harness.jobs.list({ user: USER, chat: CHAT });
    for (const agent of agents) {
      const job = list.jobs.find((j) => j.agent === agent && j.owed === true && j.state === "done" && (turnId === undefined || j.scope.turn === turnId));
      if (job === undefined) return false;
      const row = b.app.db.query<{ ended: number | null }, [string, string]>("SELECT ended FROM job WHERE user = ? AND id = ?").get(USER, job.id);
      if (row === null || row.ended === null) return false;
    }
    return true;
  });
  await b.turns.ledger.settled();
}

/**
 * Opens an RPE bed on the 21 shipped folder definitions (zero custom `.agents/` files) whose
 * `restart()` performs a graceful shutdown (`app.close()`) and reopens directly on the exact same
 * data directory and SQLite/seat state on disk.
 */
async function openGracefulShippedBed(options: { answers: Answer[]; global?: string }) {
  const PASSWORD = "brass and lamp oil";
  const root = await mkdtemp(join(tmpdir(), "rpe-shipped-restart-"));
  const paths = dataPaths(join(root, "rpe"));
  await prepareDataFolder(paths);
  await writeFile(paths.globalConfig, `stack: { off: [] }\n${options.global ?? ""}`, "utf8");

  const db = new StandInDb();
  db.write({ user: [{ id: USER, name: "Marlow", email: "marlow@example.invalid", username: "marlow" }], characters: [], chats: [], messages: [], world_books: [], world_book_entries: [], personas: [], presets: [], settings: [], message_breakdowns: [] });
  db.run("INSERT INTO settings (key, value, user_id) VALUES (?, ?, ?)", "activeLoomPresetId", JSON.stringify(PRESET), USER);
  const host = new StandIn();
  host.db = db;
  host.presets.set(PRESET, {
    id: PRESET,
    name: "Lamp",
    blocks: [
      { id: "b-main", name: "Main", role: "system", content: "You narrate a lighthouse on Gannet Rock, one scene at a time." },
      { id: "b-history", name: "Chat History", role: "system", content: "", marker: "chat_history" },
    ],
  });
  host.addChat({ id: CHAT, user: USER, name: "The lighthouse", character: CHARACTER, messages: [{ id: "m-greeting", role: "assistant", content: GREETING }] });

  const server = new LumiverseServer({ clock: REAL_CLOCK, db, host, accounts: [{ id: USER, username: "marlow", password: PASSWORD }] });
  const { id: extId } = await installRpe(host, { code: (api) => startExtension(api) });
  const signIn = await new LumiverseSession({ base: server.base, fetch: server.fetch, signIn: null, save: async () => undefined, owner: () => USER, clock: REAL_CLOCK, log: () => undefined }).signIn("marlow", PASSWORD);
  await new SecretsFile(paths.secrets).write("lumiverse", { ...signIn });

  const logged: Logged[] = [];
  const log = {
    debug: (message: string, fields?: Record<string, unknown>) => logged.push({ level: "debug", message, ...(fields !== undefined ? { fields: fields as Logged["fields"] } : {}) }),
    info: (message: string, fields?: Record<string, unknown>) => logged.push({ level: "info", message, ...(fields !== undefined ? { fields: fields as Logged["fields"] } : {}) }),
    warn: (message: string, fields?: Record<string, unknown>) => logged.push({ level: "warn", message, ...(fields !== undefined ? { fields: fields as Logged["fields"] } : {}) }),
    error: (message: string, fields?: Record<string, unknown>) => logged.push({ level: "error", message, ...(fields !== undefined ? { fields: fields as Logged["fields"] } : {}) }),
  };

  const model = scriptedModel(options.answers, { contextWindow: AUTHOR_WINDOW, maxTokens: 4_000 });
  const config = configOf({ port: 0, lumiverse: { url: server.base, user: USER, database: db.path, connection: CONNECTION } }, {}, "shipped graceful restart test");
  let providerKey: string | null = null;
  const limitMs = Number(process.env.RPE_TEST_LIMIT_MS) || 5_000;
  const until = async <T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>): Promise<T> => {
    const end = Date.now() + limitMs;
    for (;;) {
      const v = await check();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await Bun.sleep(5);
    }
  };

  const startApp = async () => {
    const listed = rigModels([model]);
    const scripted: Pick<CreateHarnessOptions, "models"> = {
      models: {
        models: () => listed,
        agentModel: async (choice) => model.agentModel(choice.effort === undefined || choice.effort === "inherit" || choice.effort === "auto" ? "off" : choice.effort),
      },
    };
    const composition = compose({ fetch: server.fetch, open: server.open, harness: scripted });
    const app = await openApp({ paths, config, version: "shipped-restart", areas: [...composition.areas], ui: null, log });
    const turns = composition.turns();
    if (turns === null) throw new Error("turn lane missing");
    providerKey ??= (await app.auth.makeKey("provider")).key;
    const token = (await app.auth.mintPageToken(USER, "extension")).token;
    const listening = await app.start();
    const origins = new Set([new URL(listening.url).origin, new URL(listening.loopback).origin]);
    for (const origin of origins) host.servers.set(origin, (request) => fetch(request));
    await until("extension registration", () => {
      const registered = readRegistration(JSON.parse(host.readFile(`users/${USER}/extensions/${EXTENSION_IDENTIFIER}/${REGISTRATION_FILE}`) ?? "null"));
      return registered !== null && origins.has(new URL(registered.base).origin) ? registered : null;
    });
    await until("event socket open", () => composition.door.lumiverse()?.events.open);
    host.connections.set(CONNECTION, { id: CONNECTION, base: `${listening.url}/v1`, key: providerKey, model: "rpe" });

    const page = async <T>(method: "GET" | "POST", path: string, body?: unknown) => {
      const res = await fetch(`${listening.url}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: (await res.json()) as T };
    };
    return { app, composition, turns, page, close: () => app.close() };
  };

  let current = await startApp();
  const close = async () => {
    await Promise.resolve().then(() => current.close()).catch(() => undefined);
    await Promise.resolve().then(() => host.spindle.disable(ADMIN, extId)).catch(() => undefined);
    await Promise.resolve().then(() => server.stop()).catch(() => undefined);
    await Promise.resolve().then(() => db.close()).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  };

  try {
    const doc = world();
    const rev = hashJson(doc);
    await current.app.writes.run(() => {
      const store = current.turns.store.user(USER);
      store.putWorld(rev, doc);
      store.createChat({ id: CHAT, world: doc.id, revision: rev });
    });
  } catch (error) {
    await close();
    throw error;
  }

  return {
    get current() {
      return current;
    },
    host,
    model,
    logged,
    until,
    stop: async () => {
      await current.close();
    },
    reopen: async () => {
      current = await startApp();
    },
    restart: async () => {
      await current.close();
      current = await startApp();
    },
    close,
  };
}

describe("shipped folder definitions rig play (4.76 Done when)", () => {
  test("plays a `scene` turn on the shipped folder definitions: reply released by Author, owed work begun and closed for keeper and clerk, zero generalRuns", () => runWithBed(async (bed) => {
    const calls: { tool: string; error: boolean }[] = [];
    let early: string[] = [];
    let authorStep = 0;
    let gmStep = 0;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are the GM of this story:")) {
          gmStep += 1;
          return words("The quay gate is unlocked and the tide is still low.");
        }
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          return words("Cold salt spray drifts across the low-tide stones as Wren unlatches the iron gate.");
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          if (keeperStep === 1) {
            return call("story_record", { operations: [{ op: "beat", text: "Wren unlatched the quay gate at low tide." }] }, "sr-scene-1");
          }
          return words("Keeper recorded the scene turn.");
        }
        if (text.includes("You are the Clerk:")) {
          clerkStep += 1;
          return words("Clerk reconciled the scene turn's world record.");
        }
        calls.push(...toolResultsOf(req));
        // Standing Author on shipped folder definition:
        authorStep += 1;
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Wants: step onto the quay.\nLeaves: the mood.\nScope: one moment.\nStory lane: scene continues.\nEngine lane: check the gate.\nNeeds: GM word on the gate.</intent>\nWorkflow: scene, because the gate and tide must be right; narrator writes." },
              { call: "workflow", args: { name: "scene" }, id: "wf-scene" },
              { call: "say", args: { to: "@gm", text: "Is the quay gate unlocked and how is the tide?", wait: true }, id: "say-gm-scene" },
            ],
          };
        }
        if (authorStep === 2) {
          return call("write_reply", { part: "p1", brief: "Write Wren unlatching the unlocked quay gate at low tide." }, "wr-scene-1");
        }
        if (authorStep === 3) {
          early = b.turns.runs.ofChat(USER, CHAT).map(run => run.reply);
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-scene-1" },
              { call: "say", args: { to: "@keeper", text: "Record the quay gate beat.", for: "owed", wait: false }, id: "owe-keeper-scene" },
              { call: "say", args: { to: "@clerk", text: "Bring the world record to the reply.", for: "owed", wait: false }, id: "owe-clerk-scene" },
            ],
          };
        }
        return words("Scene turn closed.");
      }),
    });
    await playsWorld(b, world());

    b.host.send(CHAT, "I check whether the quay gate is unlocked.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    expect(gen.reply?.content).toContain("Cold salt spray drifts across the low-tide stones");
    const turn = await settledTurn(b, gen.generationId!);

    // Wait for both keeper and clerk owed jobs to complete and land in the store cleanly.
    await b.until("keeper and clerk owed jobs to finish and land", async () => {
      const list = await b.turns.harness.jobs.list({ user: USER, chat: CHAT });
      const keeper = list.jobs.find((j) => j.agent === "keeper" && j.owed === true && j.state === "done");
      const clerk = list.jobs.find((j) => j.agent === "clerk" && j.owed === true && j.state === "done");
      if (keeper === undefined || clerk === undefined) return false;
      const landed = (id: string): boolean => {
        const row = b.app.db.query<{ ended: number | null }, [string, string]>("SELECT ended FROM job WHERE user = ? AND id = ?").get(USER, id);
        return row !== null && row.ended !== null;
      };
      return landed(keeper.id) && landed(clerk.id);
    });
    await b.turns.ledger.settled();

    expect(gmStep).toBe(1);
    expect(narratorStep).toBe(1);
    expect(keeperStep).toBeGreaterThanOrEqual(2);
    expect(clerkStep).toBe(1);

    const u = b.turns.store.user(USER);
    const nextStory = new StoryRecord(storyAt(u, CHAT, null), storySliceOf(u.afterHead(CHAT).state.state));
    expect(nextStory.of("beat").some((bt) => bt.fields.text === "Wren unlatched the quay gate at low tide.")).toBe(true);

    const led = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(led.owed.find((o) => o.item === "story")?.status).toBe("closed");
    expect(led.owed.find((o) => o.item === "cast")?.status).toBe("closed");
    expect(led.owed.find((o) => o.item === "engine")?.status).toBe("closed");

    expect(early).toEqual([""]);
    expect(gen.reply?.content.split("Cold salt spray")).toHaveLength(2);
    for (const tool of ["workflow", "write_reply", "reply_release"]) {
      expect(calls.filter(c => c.tool === tool).map(c => c.error)).toEqual([false]);
    }
    // Inspect the same choice through the issuer's file reader. A nearer
    // source with identical bytes must still invalidate the earlier pin.
    const request = b.requests.find(item => item.scope.turn === turn.id)!;
    const { scope, lead, purpose } = request;
    const limits = { nodes: 1000, scan: 120, documentBytes: 262144 };
    const read = (session?: string) => leadChoice(b.turns, scope, { lead, session, purpose, workflow: "scene" },
      limits, () => !b.app.builds.barred);
    await expect(read()).rejects.toMatchObject({ code: "forbidden" });
    const original = await read(lead);
    expect(original.workflowTool).toBeTrue();
    expect(original.contracts).toBeTrue();
    expect(original.actor.key).toBe(lead);
    const dir = join(b.app.paths.files, ".workflows");
    await mkdir(dir, { recursive: true });
    const file = await b.turns.files.readBytes(scope, "@shipped/workflows/scene.md", { offset: 0, length: limits.documentBytes });
    if (file.status !== "bytes") throw Error(file.status);
    await writeFile(join(dir, "scene.md"), file.data);
    const changed = await read(lead);
    expect(changed.source.rev).toBe(original.source.rev);
    expect(changed.source.digest).not.toBe(original.source.digest);

    // Zero runs fell back to unsectioned general keys!
    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 30_000);

  test("plays a `production` turn of one table on the shipped folder definitions: play/quay table, perceive, narrator part, reply released, owed work begun for keeper and clerk, zero generalRuns", () => runWithBed(async (bed) => {
    let authorStep = 0;
    let directorStep = 0;
    let refereeStep = 0;
    let wrenStep = 0;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;
    let wrenId = "";
    let editorDraft = "";
    let keeperRead = "";
    let landing: { tool: string; error: boolean; text: string }[] = [];
    let beforeRelease: { tool: string; error: boolean; text: string } | undefined;
    const changed = "The ferryman waves a blue flag.";
    const cut = "He names his accomplice.";
    const final = "The ferryman waves a green flag.";

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are one person of the story:")) {
          wrenStep += 1;
          return words("I keep the brass key in my coat pocket and ask who sent the ferryman.");
        }
        // Referee uses `director/referee.md` (distinct from standing director's `director/system-prompt.md`).
        if (text.includes("You lead a table the way someone leads a game for friends.")) {
          refereeStep += 1;
          if (refereeStep === 1) {
            return call(
              "window",
              {
                make: {
                  name: "play/quay",
                  life: "turn",
                  members: [
                    { who: `@character:${wrenId}`, as: "writer" },
                    { who: "@author", as: "reader" },
                  ],
                  parts: [{ name: "scene", text: "Rain falls on the stone quay beside the harbor ferry." }],
                },
              },
              "w-make-quay",
            );
          }
          if (refereeStep === 2) {
            return call("say", { to: "play/quay", text: "The ferryman holds out a wet hand and asks for the harbor key.", hear: [`@character:${wrenId}`], wait: true }, "say-quay-wren");
          }
          if (refereeStep === 3) return call("say", { to: "play/quay", text: changed, hear: [] }, "say-flag");
          if (refereeStep === 4) return call("say", { to: "play/quay", text: cut, hear: [] }, "say-name");
          if (refereeStep === 5) {
            return call("perceive", { table: "play/quay" }, "perc-quay-1");
          }
          if (refereeStep === 6) return call("perceive", { landed: [{ line: changed, text: "The signal is lost." }] }, "premature-landing");
          beforeRelease = toolResultsOf(req).find((r) => r.tool === "perceive");
          return words("Table play/quay closed: Wren kept the brass key and questioned who sent the ferryman.");
        }
        if (text.includes("You are the director of this story:")) {
          directorStep += 1;
          if (directorStep === 1) {
            return call("delegate", { agent: "director", for: "referee", brief: "Referee table play/quay for beat b01 with Wren Hale." }, "del-referee-1");
          }
          return words("Beat b01 played at play/quay: Wren kept the key and asked who sent the ferryman.");
        }
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          return words(`${changed} ${cut} Wren keeps her fingers closed around the brass key inside her coat. "Who sent you?" she asks.`);
        }
        if (text.includes("A draft has been written, and before it goes to the player you read it.")) {
          if (editorDraft !== "") return words("The flag is green. The accomplice is not named.");
          editorDraft = text;
          return call("reply_edit", { part: "p1", old: `${changed} ${cut}`, new: final }, "editor-mend");
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          if (keeperStep === 1) {
            keeperRead = text;
            return call("perceive", { landed: [{ line: changed, text: final }, { line: cut, text: "He gives no name." }] }, "keeper-landed");
          }
          if (keeperStep === 2) {
            landing = toolResultsOf(req);
            return call("story_record", { operations: [{ op: "beat", text: "Wren kept the harbor key and questioned the ferryman on the quay." }] }, "sr-prod-1");
          }
          return words("Keeper recorded the production turn.");
        }
        if (text.includes("You are the Clerk:")) {
          clerkStep += 1;
          return words("Clerk reconciled the production turn's world record.");
        }
        // Standing Author on shipped folder definition:
        authorStep += 1;
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Wants: test whether Wren hands over the key.\nLeaves: Wren's choice.\nScope: one table.\nStory lane: key choice.\nEngine lane: quay.\nNeeds: table play.</intent>\nWorkflow: production, because Wren's choice turns the scene; narrator writes." },
              { call: "workflow", args: { name: "production" }, id: "wf-prod" },
              {
                call: "window",
                args: {
                  make: {
                    name: "outline",
                    life: "turn",
                    parts: [
                      { name: "end", text: "Wren has decided whether to trust the ferryman with the harbor key." },
                      { name: "b01", text: `tabletop\n@character:${wrenId} faces the ferryman on the quay over the harbor key.` },
                    ],
                  },
                },
                id: "w-outline-prod",
              },
            ],
          };
        }
        if (authorStep === 2) {
          return call("say", { to: "@director", text: "Play beat b01 (Wren and the ferryman on the quay).", wait: true }, "say-dir-prod");
        }
        if (authorStep === 3) {
          return call("write_reply", { part: "p1", beats: ["b01"], brief: "Tell beat b01 from play/quay in third person past tense." }, "wr-prod-1");
        }
        if (authorStep === 4) return call("delegate", { agent: "editor", brief: "Mend the signal in p1 and cut the disclosure.", wait: true }, "prod-editor");
        if (authorStep === 5) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-prod-1" },
              { call: "say", args: { to: "@keeper", text: "Record beat b01 and what Wren lived at play/quay.", for: "owed", wait: false }, id: "owe-keeper-prod" },
              { call: "say", args: { to: "@clerk", text: "Bring the world record to the reply.", for: "owed", wait: false }, id: "owe-clerk-prod" },
            ],
          };
        }
        return words("Production turn closed.");
      }),
    });
    await playsWorld(b, world());
    // Seed principal character Wren Hale in the cast record so `@character:<id>` resolves cleanly.
    const wren = await b.app.writes.run(() => {
      const c = addCharacter(b.app.db, USER, CHAT, "Wren Hale", Date.now());
      pinCasting(b.app.db, USER, c.id, "principal", { chat: CHAT, now: Date.now() });
      return c;
    });
    wrenId = wren.id;

    b.host.send(CHAT, "The ferryman steps up through the rain and asks Wren for the harbor key.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    expect(editorDraft).toContain(`${changed} ${cut}`);
    expect(gen.reply?.content).toContain("Who sent you?");
    expect(gen.reply?.content).toContain(final);
    expect(gen.reply?.content).not.toContain(changed);
    expect(gen.reply?.content).not.toContain(cut);
    const turn = await settledTurn(b, gen.generationId!);
    const session = b.turns.runs.ofTurn(USER, turn.id)[0]!.session;
    const [saved] = await b.turns.given({ user: USER, chat: CHAT, session, turn: turn.id }, { id: "keeper-read", definition: "keeper" }, ["turn:reply(saved)"], { task: "", preview: true });
    expect(saved?.text).toContain(gen.reply!.content);

    // Wait for both keeper and clerk owed jobs to complete and land in the store cleanly.
    await b.until("keeper and clerk owed jobs to finish and land", async () => {
      const list = await b.turns.harness.jobs.list({ user: USER, chat: CHAT });
      const keeper = list.jobs.find((j) => j.agent === "keeper" && j.owed === true && j.state === "done");
      const clerk = list.jobs.find((j) => j.agent === "clerk" && j.owed === true && j.state === "done");
      if (keeper === undefined || clerk === undefined) return false;
      const landed = (id: string): boolean => {
        const row = b.app.db.query<{ ended: number | null }, [string, string]>("SELECT ended FROM job WHERE user = ? AND id = ?").get(USER, id);
        return row !== null && row.ended !== null;
      };
      return landed(keeper.id) && landed(clerk.id);
    });
    await b.turns.ledger.settled();

    expect(directorStep).toBeGreaterThanOrEqual(2);
    expect(refereeStep).toBeGreaterThanOrEqual(4);
    expect(wrenStep).toBe(1);
    expect(narratorStep).toBe(1);
    expect(keeperStep).toBeGreaterThanOrEqual(2);
    expect(clerkStep).toBe(1);

    // An owed job lands after the played turn. Read what Wren will carry into the next one.
    const u = b.turns.store.user(USER);
    const next = u.afterHead(CHAT).state.state;
    const cast = new CastRecord(castAt(u, CHAT, null), castSliceOf(next.areas));
    const perceptions = cast.of(wrenId, "perception");
    expect(perceptions.some((p) => String(p.fields.content ?? "").includes("asks for the harbor key"))).toBe(true);
    expect(keeperRead).toContain(final);
    expect(beforeRelease?.error).toBe(true);
    expect(beforeRelease?.text).toContain("I could not open the play");
    const jobs = await b.turns.harness.jobs.list({ user: USER, chat: CHAT });
    const keeper = jobs.jobs.find((j) => j.agent === "keeper" && j.owed && j.scope.turn === turn.id)!;
    expect(keeper.scope.session).not.toBe(session);
    expect(landing).toEqual([expect.objectContaining({ tool: "perceive", error: false })]);
    const witnessed = perceptions.map((p) => p.fields.content).join("\n");
    expect(witnessed).toContain(final);
    expect(witnessed).toContain("He gives no name.");
    expect(witnessed).not.toContain(changed);
    expect(witnessed).not.toContain(cut);
    expect(witnessed).not.toContain("The signal is lost.");

    // Beat was recorded by keeper's owed piece, and both keeper + clerk owed items closed on the ledger!
    const nextStory = new StoryRecord(storyAt(u, CHAT, null), storySliceOf(next));
    expect(nextStory.of("beat").some((bt) => bt.fields.text === "Wren kept the harbor key and questioned the ferryman on the quay.")).toBe(true);

    const led = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(led.owed.find((o) => o.item === "story")?.status).toBe("closed");
    expect(led.owed.find((o) => o.item === "cast")?.status).toBe("closed");
    expect(led.owed.find((o) => o.item === "engine")?.status).toBe("closed");

    // Zero runs fell back to unsectioned general keys!
    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 30_000);

  test("Keeper reads the saved reply when the host changed and removed released lines", () => runWithBed(async (bed) => {
    let step = 0;
    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        if (reqText(req).includes("You are the narrator of this chat:")) return words("A red sail. The cipher is ash. Rain falls.");
        step++;
        if (step === 1) return call("workflow", { name: "scene" }, "wf");
        if (step === 2) return call("write_reply", { part: "p1", brief: "Describe the approaching boat." }, "wr");
        if (step === 3) return call("reply_release", {}, "rel");
        return words("Closed.");
      }),
    });
    await playsWorld(b, world());
    b.host.regexScripts = [{ find: "red sail\\. The cipher is ash\\.", replace: "white sail." }];
    b.host.send(CHAT, "I watch the boat.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    const turn = await settledTurn(b, gen.generationId!);
    const run = b.turns.runs.byGeneration(USER, gen.generationId!)!;
    expect(run.reply).toContain("red sail. The cipher is ash.");
    expect(run.saved).toBe("A white sail. Rain falls.");
    const [saved, owed] = await b.turns.given(
      { user: USER, chat: CHAT, session: run.session, turn: turn.id },
      { id: "keeper-read", definition: "keeper", key: "keeper" },
      ["turn:reply(saved)", "turn:owed(story)"], { task: "", preview: true },
    );
    expect(saved?.text).toBe(run.saved!);
    expect(owed?.text).toContain(run.saved!);
    expect(owed?.text).not.toContain("The player edited");
  }), 30_000);

  test("Surface 3 (`ruling`): pure 0-write OOC ruling opens zero owed items and wakes neither keeper nor clerk", () => runWithBed(async (bed) => {
    let authorStep = 0;
    let gmStep = 0;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are the GM of this story:")) {
          gmStep += 1;
          return words("OOC odds: swimming the harbor channel at low tide is a routine check (DC 10), taking 8 minutes. No world state changed.");
        }
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          return words("Out of character: at low tide, crossing the harbor channel is a routine swim check (DC 10) taking about 8 minutes. The story remains where it stood.");
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          return words("Keeper should not have woken.");
        }
        if (text.includes("You are the Clerk:")) {
          clerkStep += 1;
          return words("Clerk should not have woken.");
        }
        authorStep += 1;
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Wants: OOC odds for swimming the channel.\nLeaves: the story paused.\nScope: ruling only.\nStory lane: none.\nEngine lane: odds query only.\nNeeds: GM odds.</intent>\nWorkflow: ruling, because this is an out-of-character question with zero state changes." },
              { call: "workflow", args: { name: "ruling" }, id: "wf-ruling" },
              { call: "say", args: { to: "@gm", text: "What are the OOC odds and time to swim the harbor channel at low tide?", wait: true }, id: "say-gm-ruling" },
            ],
          };
        }
        if (authorStep === 2) {
          return call("write_reply", { part: "p1", brief: "Write a plain OOC ruling: low-tide channel swim is DC 10 and takes 8 minutes; nothing in the story changed." }, "wr-ruling-1");
        }
        if (authorStep === 3) {
          return call("reply_release", {}, "rel-ruling-1");
        }
        return words("Ruling turn closed.");
      }),
    });
    await playsWorld(b, world());

    b.host.send(CHAT, "((OOC: What are the odds of swimming across the harbor channel at low tide?))");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    expect(gen.reply?.content).toContain("DC 10");
    const turn = await settledTurn(b, gen.generationId!);
    await b.turns.ledger.settled();

    const led = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(led.owed).toEqual([]);
    expect(led.state).toBe("settled");
    expect(gmStep).toBe(1);
    expect(narratorStep).toBe(1);
    expect(keeperStep).toBe(0);
    expect(clerkStep).toBe(0);
    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 30_000);

  test("Surface 4 (`line` + multi-span `window` `let_go`): letting go across toolResult boundaries succeeds with zero record/work mismatch", () => runWithBed(async (bed) => {
    let authorStep = 0;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;
    let turn1Id = "";
    let windowListText = "";
    let letGoNames: string[] = [];
    let letGoResult: { tool: string; error: boolean; text: string } | undefined;

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          if (narratorStep === 1) return words('"The lantern oil will hold until dawn," Wren says quietly.');
          return words('"Shut the leeward latch before the mist comes in," Wren adds.');
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          return words(`Keeper recorded line turn ${keeperStep}.`);
        }
        if (text.includes("You are the Clerk:")) {
          clerkStep += 1;
          return words(`Clerk reconciled line turn ${clerkStep}.`);
        }
        authorStep += 1;
        // Turn 1: workflow("line") + write_reply + reply_release + owed keeper/clerk across multiple tool calls.
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Wants: one short spoken line on the quay.\nLeaves: the rest.\nScope: one line.\nStory lane: brief exchange.\nEngine lane: none.\nNeeds: reply.</intent>\nWorkflow: line." },
              { call: "workflow", args: { name: "line" }, id: "wf-line-1" },
              { call: "write_reply", args: { part: "p1", brief: "Write Wren's single spoken line about the lantern oil." }, id: "wr-line-1" },
            ],
          };
        }
        if (authorStep === 2) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-line-1" },
              { call: "say", args: { to: "@keeper", text: "Record Turn 1 line.", for: "owed", wait: false }, id: "owe-keeper-line-1" },
              { call: "say", args: { to: "@clerk", text: "Bring the world record to Turn 1 line.", for: "owed", wait: false }, id: "owe-clerk-line-1" },
            ],
          };
        }
        if (authorStep === 3) {
          return words("Turn 1 line closed.");
        }
        // Turn 2: workflow("line") + window({}) inspect -> multi-entry window({ let_go }) spanning tool calls/results -> write_reply + release.
        if (authorStep === 4) {
          return {
            pieces: [
              { text: "<intent>Wants: second spoken line while trimming Turn 1 from the standing window.\nLeaves: the mood.\nScope: one line.\nStory lane: brief exchange.\nEngine lane: none.\nNeeds: window tidy + reply.</intent>\nWorkflow: line." },
              { call: "workflow", args: { name: "line" }, id: "wf-line-2" },
              { call: "window", args: {}, id: "win-list-2" },
            ],
          };
        }
        if (authorStep === 5) {
          const listRes = toolResultsOf(req).find((r) => r.tool === "window");
          windowListText = listRes?.text ?? "";
          // Gather multiple carried items from Turn 1 / earlier calls spanning toolResult boundaries.
          const found = new Set<string>();
          if (turn1Id !== "") found.add(`piece:${turn1Id}`);
          for (const match of windowListText.matchAll(/\b((?:piece|call|briefing|given|reply):[^\s,;()]+)/g)) {
            if (match[1] !== undefined) found.add(match[1]);
          }
          letGoNames = [...found].slice(0, 4);
          return call(
            "window",
            { let_go: letGoNames.map((name) => ({ name, note: "Turn 1 line already settled." })) },
            "win-letgo-2",
          );
        }
        if (authorStep === 6) {
          letGoResult = toolResultsOf(req).find((r) => r.tool === "window");
          return call("write_reply", { part: "p1", brief: "Write Wren's second spoken line about shutting the leeward latch." }, "wr-line-2");
        }
        if (authorStep === 7) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-line-2" },
              { call: "say", args: { to: "@keeper", text: "Record Turn 2 line.", for: "owed", wait: false }, id: "owe-keeper-line-2" },
              { call: "say", args: { to: "@clerk", text: "Bring the world record to Turn 2 line.", for: "owed", wait: false }, id: "owe-clerk-line-2" },
            ],
          };
        }
        return words("Turn 2 line closed.");
      }),
    });
    await playsWorld(b, world());

    b.host.send(CHAT, "I ask Wren whether the lantern oil will hold.");
    const gen1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen1.error).toBeNull();
    const turn1 = await settledTurn(b, gen1.generationId!);
    turn1Id = turn1.id;
    await waitOwedLanded(b, ["keeper", "clerk"], turn1.id);

    b.host.send(CHAT, "I glance toward the leeward shutter.");
    const gen2 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen2.error).toBeNull();
    expect(gen2.reply?.content).toContain("leeward latch");
    const turn2 = await settledTurn(b, gen2.generationId!);
    await waitOwedLanded(b, ["keeper", "clerk"], turn2.id);

    expect(windowListText).toContain(`piece:${turn1.id}`);
    expect(letGoNames.length).toBeGreaterThanOrEqual(2);
    expect(letGoResult?.error).toBe(false);
    expect(b.logged.some((l) => `${l.message} ${JSON.stringify(l.fields ?? {})}`.includes("differs from the agent's work"))).toBe(false);

    for (const tid of [turn1.id, turn2.id]) {
      const led = await b.turns.ledger.read(USER, CHAT, tid);
      expect(led.owed.find((o) => o.item === "story")?.status).toBe("closed");
      expect(led.owed.find((o) => o.item === "cast")?.status).toBe("closed");
      expect(led.owed.find((o) => o.item === "engine")?.status).toBe("closed");
    }
    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 30_000);

  test("Surface 5 (`swipe` fork): `play_carry`, post-fork `say(wait: true)` to `@gm`, and async helper `delegate(wait: false)` + `listen` resolve cleanly without deadlock", () => runWithBed(async (bed) => {
    const loreHelperHold = gate();
    let authorStep = 0;
    let gmStep = 0;
    let loreHelperStep = 0;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;

    let playCarryRes: { tool: string; error: boolean; text: string } | undefined;
    let gmSwipeSayRes: { tool: string; error: boolean; text: string } | undefined;
    let delegateRes: { tool: string; error: boolean; text: string } | undefined;
    let listenRes: { tool: string; error: boolean; text: string } | undefined;

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You were started to look into the lore for someone of the company.")) {
          loreHelperStep += 1;
          return {
            pieces: [
              { hold: loreHelperHold },
              { text: "Harbor lore check: the lower quay steps are carved slate above the tideline." },
            ],
          };
        }
        if (text.includes("You are the GM of this story:")) {
          gmStep += 1;
          if (gmStep === 1) {
            return call("world_apply", { operations: [{ op: "pass_time", minutes: 20, source: { from: "gm" } }] }, "wa-swipe-gm-1");
          }
          if (gmStep === 2) {
            return words("Twenty minutes passed; the lower harbor steps are now above the waterline.");
          }
          // Post-fork call on Attempt 1 (swipe):
          return words("Confirmed on swipe: the carried twenty minutes stand and the lower slate steps remain clear.");
        }
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          if (narratorStep === 1) return words("Attempt one: twenty minutes ebb away while fog hides the harbor steps.");
          return words("Attempt two: clear dusk reveals the carried twenty minutes and the carved slate steps.");
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          return words(`Keeper recorded swipe attempt ${keeperStep}.`);
        }
        if (text.includes("You are the Clerk:")) {
          clerkStep += 1;
          return words(`Clerk reconciled swipe attempt ${clerkStep}.`);
        }
        authorStep += 1;
        // Attempt 0 (initial turn): stage +20 min via @gm, write & release reply #1, wake owed work.
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Wants: wait twenty minutes for the tide.\nLeaves: the weather.\nScope: one scene.\nStory lane: harbor wait.\nEngine lane: pass 20 minutes.\nNeeds: GM clock move.</intent>\nWorkflow: scene." },
              { call: "workflow", args: { name: "scene" }, id: "wf-sw-1" },
              { call: "say", args: { to: "@gm", text: "Pass twenty minutes and check the tide at the harbor steps.", wait: true }, id: "say-gm-sw-1" },
            ],
          };
        }
        if (authorStep === 2) {
          return call("write_reply", { part: "p1", brief: "Write attempt one: twenty minutes pass while fog hides the harbor steps." }, "wr-sw-1");
        }
        if (authorStep === 3) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-sw-1" },
              { call: "say", args: { to: "@keeper", text: "Record attempt one.", for: "owed", wait: false }, id: "owe-k-sw-1" },
              { call: "say", args: { to: "@clerk", text: "Reconcile attempt one.", for: "owed", wait: false }, id: "owe-c-sw-1" },
            ],
          };
        }
        if (authorStep === 4) {
          return words("Attempt one closed.");
        }
        // Attempt 1 (swipe on forked standing sessions!): play_carry -> post-fork say(@gm, wait: true) + async delegate + listen -> write & release reply #2.
        if (authorStep === 5) {
          return {
            pieces: [
              { text: "<intent>Wants: another telling of the carried tide wait.\nLeaves: framing.\nScope: swipe.\nStory lane: carry play.\nEngine lane: confirm carried clock.\nNeeds: play_carry, GM confirmation, async lore check.</intent>\nWorkflow: scene." },
              { call: "tool_use", args: { name: "play_carry", args: {} }, id: "carry-sw-2" },
            ],
          };
        }
        if (authorStep === 6) {
          playCarryRes = toolResultsOf(req).find((r) => r.tool === "tool_use");
          return {
            pieces: [
              { call: "say", args: { to: "@gm", text: "Confirm the carried state on the swipe.", wait: true }, id: "say-gm-sw-2" },
              { call: "delegate", args: { agent: "co-writer", for: "lore", brief: "Check the harbor steps lore for the swipe.", wait: false }, id: "del-lore-sw-2" },
            ],
          };
        }
        if (authorStep === 7) {
          const results = toolResultsOf(req);
          gmSwipeSayRes = results.find((r) => r.tool === "say");
          delegateRes = results.find((r) => r.tool === "delegate");
          // Release the held async standing @co-writer stretch right after listen parks on it.
          setTimeout(() => loreHelperHold.open(), 25);
          return call("listen", { until: ["@co-writer"] }, "listen-sw-2");
        }
        if (authorStep === 8) {
          listenRes = toolResultsOf(req).find((r) => r.tool === "listen");
          return call("write_reply", { part: "p1", brief: "Write attempt two: clear dusk over the carried tide and carved slate steps." }, "wr-sw-2");
        }
        if (authorStep === 9) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-sw-2" },
              { call: "say", args: { to: "@keeper", text: "Record attempt two.", for: "owed", wait: false }, id: "owe-k-sw-2" },
              { call: "say", args: { to: "@clerk", text: "Reconcile attempt two.", for: "owed", wait: false }, id: "owe-c-sw-2" },
            ],
          };
        }
        return words("Attempt two closed.");
      }),
    });
    await playsWorld(b, world());

    // Attempt 0:
    b.host.send(CHAT, "I wait twenty minutes on the quay for the tide to ebb.");
    const gen1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen1.error).toBeNull();
    const turn1 = await settledTurn(b, gen1.generationId!);
    await waitOwedLanded(b, ["keeper", "clerk"], turn1.id);

    const u = b.turns.store.user(USER);
    const clockAfterAttempt0 = u.stateAt(turn1.id).state.world.clock;
    expect(clockAfterAttempt0).toBeGreaterThan(u.startOf(turn1.id).state.world.clock);

    // Attempt 1 (swipe on the same chat step!):
    const gen2 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type: "swipe", message: turn1.message! });
    expect(gen2.error).toBeNull();
    expect(gen2.reply?.content).toContain("carved slate steps");
    const turn2 = await settledTurn(b, gen2.generationId!);
    expect(turn2.id).not.toBe(turn1.id);
    await waitOwedLanded(b, ["keeper", "clerk"], turn2.id);

    expect(playCarryRes?.error).toBe(false);
    expect(playCarryRes?.text).toContain("What the attempt this one replaces played is carried onto this attempt:");
    expect(u.stateAt(turn2.id).state.world.clock).toBe(clockAfterAttempt0);

    // Post-fork `say({ to: "@gm", wait: true })` returned `@gm`'s real non-empty reply text!
    expect(gmSwipeSayRes?.error).toBe(false);
    expect(gmSwipeSayRes?.text).toContain("Confirmed on swipe: the carried twenty minutes stand");

    // Async `delegate(wait: false)` + `listen({ until })` parked and resolved cleanly without deadlocking!
    expect(loreHelperStep).toBe(1);
    expect(delegateRes?.error).toBe(false);
    expect(listenRes?.error).toBe(false);
    expect(listenRes?.text).toContain("carved slate");

    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 30_000);

  test("Surface 6 (`turn.onNextMessage: ask` -> Go on interrupt + `POST /stop` zero re-wake) on shipped folder definitions", () => runWithBed(async (bed) => {
    const keeperFirstCallHold = gate();
    const keeperStopHold = gate();
    let authorStep = 0;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;
    let authorTurn3Closed = false;
    let keeperHitStopHold = false;

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "turn:\n  onNextMessage: ask\noffscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          if (narratorStep === 1) return words("Lantern light sweeps Turn 1's harbor jetty.");
          if (narratorStep === 2) return words("Sea mist rolls over Turn 2's stone pier.");
          return words("A gulls' cry echoes across Turn 3's mooring.");
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          if (keeperStep === 1) {
            // Turn 1 keeper call 1: holds at gate, then writes ONE partial beat before Go on stops it at next request!
            return {
              pieces: [
                { hold: keeperFirstCallHold },
                { call: "story_record", args: { operations: [{ op: "beat", text: "Turn 1 partial beat kept before Go on." }] }, id: "sr-s6-t1" },
              ],
            };
          }
          if (keeperStep === 2) {
            // Turn 2 keeper owed piece: receives BOTH unrecorded replies oldest-first and closes both turns!
            return words("Keeper recorded both Turn 1 and Turn 2 cleanly.");
          }
          // Turn 3 keeper owed piece: holds on `keeperStopHold` so POST /stop interrupts it mid-flight!
          keeperHitStopHold = true;
          return {
            pieces: [
              { hold: keeperStopHold },
              { text: "Turn 3 keeper stopped before finishing." },
            ],
          };
        }
        if (text.includes("You are the Clerk:")) {
          clerkStep += 1;
          return words(`Clerk reconciled turn ${clerkStep}.`);
        }
        authorStep += 1;
        // Turn 1:
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Play Turn 1 on the jetty.</intent>\nWorkflow: line." },
              { call: "workflow", args: { name: "line" }, id: "wf-s6-1" },
              { call: "write_reply", args: { part: "p1", brief: "Write Turn 1 on the jetty." }, id: "wr-s6-1" },
            ],
          };
        }
        if (authorStep === 2) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-s6-1" },
              { call: "say", args: { to: "@keeper", text: "Record Turn 1.", for: "owed", wait: false }, id: "owe-k-s6-1" },
              { call: "say", args: { to: "@clerk", text: "Reconcile Turn 1.", for: "owed", wait: false }, id: "owe-c-s6-1" },
            ],
          };
        }
        if (authorStep === 3) return words("Turn 1 closed.");
        // Turn 2:
        if (authorStep === 4) {
          return {
            pieces: [
              { text: "<intent>Play Turn 2 after Go on.</intent>\nWorkflow: line." },
              { call: "workflow", args: { name: "line" }, id: "wf-s6-2" },
              { call: "write_reply", args: { part: "p1", brief: "Write Turn 2 on the pier." }, id: "wr-s6-2" },
            ],
          };
        }
        if (authorStep === 5) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-s6-2" },
              { call: "say", args: { to: "@keeper", text: "Record Turn 1 and Turn 2.", for: "owed", wait: false }, id: "owe-k-s6-2" },
              { call: "say", args: { to: "@clerk", text: "Reconcile Turn 2.", for: "owed", wait: false }, id: "owe-c-s6-2" },
            ],
          };
        }
        if (authorStep === 6) return words("Turn 2 closed.");
        // Turn 3 (for POST /stop zero re-wake check):
        if (authorStep === 7) {
          return {
            pieces: [
              { text: "<intent>Play Turn 3 on the mooring.</intent>\nWorkflow: line." },
              { call: "workflow", args: { name: "line" }, id: "wf-s6-3" },
              { call: "write_reply", args: { part: "p1", brief: "Write Turn 3 on the mooring." }, id: "wr-s6-3" },
            ],
          };
        }
        if (authorStep === 8) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-s6-3" },
              { call: "say", args: { to: "@keeper", text: "Record Turn 3.", for: "owed", wait: false }, id: "owe-k-s6-3" },
              { call: "say", args: { to: "@clerk", text: "Reconcile Turn 3.", for: "owed", wait: false }, id: "owe-c-s6-3" },
            ],
          };
        }
        authorTurn3Closed = true;
        return words("Turn 3 closed.");
      }),
    });
    await playsWorld(b, world());

    // --- Part A: Turn 1 releases reply, clerk finishes, keeper parks mid-call 1 on `keeperFirstCallHold`. ---
    b.host.send(CHAT, "I walk out onto the jetty.");
    const gen1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen1.error).toBeNull();
    const turn1 = await settledTurn(b, gen1.generationId!);
    await waitOwedLanded(b, ["clerk"], turn1.id);
    await b.until("keeper owed job to enter call 1", () => keeperStep === 1);
    const turn1KeeperJob = (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.find((j) => j.agent === "keeper" && j.owed === true && j.scope.turn === turn1.id)!;
    expect(turn1KeeperJob).toBeDefined();

    // Send Turn 2 while keeper's Turn 1 owed stretch is parked -> next-message ask gate triggers!
    b.host.send(CHAT, "I peer out through the sea mist.");
    const gen2Promise = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    await b.until("next-message gate asking", () => b.turns.nextMessage.pending(USER, CHAT)?.state === "asking");

    type NextMessageAnswerReply = ApiRoutes["POST /api/v1/chats/:chat/next-message/answer"]["reply"];
    const goOnRes = await b.page<NextMessageAnswerReply>("POST", `/api/v1/chats/${CHAT}/next-message/answer`, { choice: "go on" });
    expect(goOnRes).toEqual({ status: 200, body: { answered: true, state: "answered" } });

    // Brief tick so `stopTurn(..., { only: "owed", atNextRequest: true })` is armed, then release keeper call 1!
    await Bun.sleep(40);
    keeperFirstCallHold.open();

    const gen2 = await gen2Promise;
    expect(gen2.error).toBeNull();
    const turn2 = await settledTurn(b, gen2.generationId!);
    await waitOwedLanded(b, ["keeper", "clerk"], turn2.id);

    // Keeper's Turn 1 job stopped at its next request (`cancelled`), yet its partial `story_record` beat stood before Turn 2!
    expect((await b.turns.harness.jobs.get(USER, turn1KeeperJob.id))?.state).toBe("cancelled");
    const u = b.turns.store.user(USER);
    const storyAtT2 = StoryRecord.read(b.turns.store, USER, storyAt(u, CHAT, turn2.id));
    expect(storyAtT2.of("beat").some((bt) => bt.fields.text === "Turn 1 partial beat kept before Go on.")).toBe(true);

    // Turn 2's Author `turn:start` mentions Turn 1's still-owed keeper record and `went_on`!
    const turn2AuthorReq = b.model.requests.find((r) => reqText(r).includes("I peer out through the sea mist."));
    expect(turn2AuthorReq).toBeDefined();
    const turn2StartText = reqText(turn2AuthorReq);
    expect(turn2StartText).toContain("Still owed by earlier turns:");
    expect(turn2StartText).toContain(`Turn ${turn1.id}, keeper:`);
    expect(turn2StartText).toContain("The player went on before the last turn was recorded.");

    // Keeper's Turn 2 `turn:owed` view listed BOTH Turn 1 and Turn 2 oldest-first, and closed both!
    const keeperReqs = b.model.requests.filter((r) => reqText(r).includes("You are the keeper:"));
    expect(keeperReqs.length).toBe(2);
    const secondKeeperText = reqText(keeperReqs[1]);
    expect(secondKeeperText).toContain("2 replies are not recorded yet, the oldest first.");
    const idxT1 = secondKeeperText.indexOf("Lantern light sweeps Turn 1's harbor jetty.");
    const idxT2 = secondKeeperText.indexOf("Sea mist rolls over Turn 2's stone pier.");
    expect(idxT1).toBeGreaterThan(-1);
    expect(idxT2).toBeGreaterThan(idxT1);

    const t1Led = await b.turns.ledger.read(USER, CHAT, turn1.id);
    const t2Led = await b.turns.ledger.read(USER, CHAT, turn2.id);
    expect(t1Led.owed.find((o) => o.item === "story")).toMatchObject({ status: "closed", closedBy: { turn: turn2.id } });
    expect(t1Led.owed.find((o) => o.item === "cast")).toMatchObject({ status: "closed", closedBy: { turn: turn2.id } });
    expect(t2Led.owed.find((o) => o.item === "story")?.status).toBe("closed");
    expect(t2Led.owed.find((o) => o.item === "cast")?.status).toBe("closed");
    expect(t2Led.owed.find((o) => o.item === "engine")?.status).toBe("closed");

    // --- Part B: Explicit `POST /stop` on an active owed piece produces ZERO post-stop wakes of `@author`! ---
    b.host.send(CHAT, "I check the harbor mooring line.");
    const gen3 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen3.error).toBeNull();
    const turn3 = await settledTurn(b, gen3.generationId!);
    await waitOwedLanded(b, ["clerk"], turn3.id);
    await b.until("Turn 3 author piece closed", () => authorTurn3Closed);
    await b.until("keeper Turn 3 owed piece holding before POST /stop", () => keeperHitStopHold);
    const turn3KeeperJob = (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.find((j) => j.agent === "keeper" && j.owed === true && j.scope.turn === turn3.id)!;
    expect(turn3KeeperJob).toBeDefined();

    const authorStepBeforeStop = authorStep;
    const stopRes = await b.page<{ stopped: boolean }>("POST", `/api/v1/chats/${CHAT}/turns/${turn3.id}/stop`);
    expect(stopRes).toEqual({ status: 200, body: { stopped: true } });
    keeperStopHold.open();

    await b.until("Turn 3 keeper owed job stopped", async () => {
      const state = (await b.turns.harness.jobs.get(USER, turn3KeeperJob.id))?.state;
      return state === "cancelled" || state === "failed" || state === "done";
    });
    await Bun.sleep(150);
    await b.turns.ledger.settled();

    expect((await b.turns.harness.jobs.get(USER, turn3KeeperJob.id))?.state).toBe("cancelled");
    expect(authorStep).toBe(authorStepBeforeStop);
    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 30_000);

  test("Surface 7a: mid-turn standing-lead graceful restart reports `/halted` (`cause: restart`) and `/go-on` resumes cleanly with zero `Session is closed` errors", async () => {
    const midTurnHold = gate();
    let authorStep = 0;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;

    const gbed = await openGracefulShippedBed({
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          return words("Wren lifts the brass shutter after the brief silence and smiles across the quay.");
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          return words("Keeper recorded the resumed turn.");
        }
        if (text.includes("You are the Clerk:")) {
          clerkStep += 1;
          return words("Clerk reconciled the resumed turn.");
        }
        authorStep += 1;
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Play a single line on the quay.</intent>\nWorkflow: line." },
              { call: "workflow", args: { name: "line" }, id: "wf-r7a-1" },
            ],
          };
        }
        if (authorStep === 2) {
          // Hold mid-turn before `write_reply` / `reply_release` so graceful restart interrupts this open turn!
          return {
            pieces: [
              { hold: midTurnHold },
              { text: "Should be interrupted before sending." },
            ],
          };
        }
        // Resumed call after `/go-on`:
        if (authorStep === 3) {
          return call("write_reply", { part: "p1", brief: "Write Wren lifting the brass shutter on the quay." }, "wr-r7a-1");
        }
        if (authorStep === 4) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-r7a-1" },
              { call: "say", args: { to: "@keeper", text: "Record the resumed turn.", for: "owed", wait: false }, id: "owe-k-r7a-1" },
              { call: "say", args: { to: "@clerk", text: "Reconcile the resumed turn.", for: "owed", wait: false }, id: "owe-c-r7a-1" },
            ],
          };
        }
        return words("Resumed turn closed.");
      }),
    });

    try {
      gbed.host.send(CHAT, "I wait for Wren to lift the shutter.");
      const firstGen = gbed.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });

      await gbed.until("standing Author parked on mid-turn call 2 before restart", () => authorStep === 2);
      const activeRun = await gbed.until("open turn run registered", () => gbed.current.turns.runs.ofChat(USER, CHAT)[0]);
      const turnId = activeRun.turn;

      // Graceful shutdown and reopen on the exact same data folder!
      await gbed.restart();
      await firstGen.catch(() => undefined);

      const haltedRes = await gbed.current.page<{ halted: { turn: string; cause: string }[] }>("GET", `/api/v1/chats/${CHAT}/halted`);
      expect(haltedRes.status).toBe(200);
      expect(haltedRes.body.halted).toEqual([expect.objectContaining({ turn: turnId, cause: "restart" })]);

      const goRes = await gbed.current.page<ApiRoutes["POST /api/v1/chats/:chat/turns/:turn/go-on"]["reply"]>(
        "POST",
        `/api/v1/chats/${CHAT}/turns/${turnId}/go-on`,
        {},
      );
      expect(goRes.status).toBe(200);
      expect("started" in goRes.body).toBe(true);

      // Wait for the resumed turn to finish releasing the reply and settling cleanly, plus owed work!
      await gbed.until(
        "resumed turn to settle with reply",
        () => gbed.current.turns.store.user(USER).turn(turnId)?.status === "done" && gbed.current.turns.runs.ofChat(USER, CHAT).length === 0,
      );
      await gbed.until("resumed turn owed jobs to finish", async () => {
        const list = await gbed.current.turns.harness.jobs.list({ user: USER, chat: CHAT });
        const k = list.jobs.find((j) => j.agent === "keeper" && j.owed === true && j.state === "done");
        const c = list.jobs.find((j) => j.agent === "clerk" && j.owed === true && j.state === "done");
        return k !== undefined && c !== undefined;
      });
      await gbed.current.turns.ledger.settled();

      expect(narratorStep).toBe(1);
      expect(keeperStep).toBe(1);
      expect(clerkStep).toBe(1);
      expect(gbed.host.chats.get(CHAT)?.messages.at(-1)?.content).toContain("lifts the brass shutter");
      expect(gbed.logged.filter((l) => `${l.message} ${JSON.stringify(l.fields ?? {})}`.includes("Session is closed"))).toEqual([]);
      expect(await gbed.current.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
    } finally {
      await gbed.close();
    }
  }, 30_000);

  test("Surface 7b: `402: Insufficient Balance` credit error during `@clerk` owed stretch records `owed_failed` passively with zero `@author` wake ping-pong", () => runWithBed(async (bed) => {
    const clerkFailHold = gate();
    let authorStep = 0;
    let authorClosed = false;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          return words("The harbor lantern flickers once against the rising tide.");
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          return words("Keeper recorded the harbor lantern turn.");
        }
        if (text.includes("You are the Clerk:")) {
          clerkStep += 1;
          return { pieces: [{ hold: clerkFailHold }], end: { error: "402: Insufficient Balance" } };
        }
        authorStep += 1;
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Play a brief lantern exchange.</intent>\nWorkflow: line." },
              { call: "workflow", args: { name: "line" }, id: "wf-402-1" },
              { call: "write_reply", args: { part: "p1", brief: "Write the harbor lantern flickering." }, id: "wr-402-1" },
            ],
          };
        }
        if (authorStep === 2) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-402-1" },
              { call: "say", args: { to: "@keeper", text: "Record the lantern flicker.", for: "owed", wait: false }, id: "owe-k-402-1" },
              { call: "say", args: { to: "@clerk", text: "Bring the world record to the reply.", for: "owed", wait: false }, id: "owe-c-402-1" },
            ],
          };
        }
        authorClosed = true;
        return words("Turn closed cleanly.");
      }),
    });
    await playsWorld(b, world());

    b.host.send(CHAT, "I watch the harbor lantern flicker.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    const turn = await settledTurn(b, gen.generationId!);
    await b.until("author turn piece closed", () => authorClosed);
    await waitOwedLanded(b, ["keeper"], turn.id);
    const authorStepAtClose = authorStep;

    // Release `@clerk`'s `402: Insufficient Balance` failure AFTER `@author` has closed and gone idle.
    clerkFailHold.open();
    await b.until("clerk owed job to fail on 402 Insufficient Balance", async () => {
      const list = await b.turns.harness.jobs.list({ user: USER, chat: CHAT });
      return list.jobs.some((j) => j.agent === "clerk" && j.owed === true && j.state === "failed");
    });
    await Bun.sleep(150);
    await b.turns.ledger.settled();

    // Credit failure was NOT retried and did NOT wake `@author` in a failure-notice ping-pong loop!
    expect(narratorStep).toBe(1);
    expect(keeperStep).toBe(1);
    expect(clerkStep).toBe(1);
    expect(authorStep).toBe(authorStepAtClose);

    const told = b.app.db.query<{ body: string }, [string, string]>("SELECT body FROM turn_told WHERE user = ? AND turn = ? AND kind = 'owed_failed'").all(USER, turn.id);
    expect(told.length).toBeGreaterThan(0);
    expect(told[0]!.body).toContain("What it had recorded stands, and the rest stays owed.");
    expect(b.logged.some((l) => `${l.message} ${JSON.stringify(l.fields ?? {})}`.includes("Insufficient Balance"))).toBe(true);

    const led = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(led.owed.find((o) => o.item === "story")?.status).toBe("closed");
    expect(led.owed.find((o) => o.item === "cast")?.status).toBe("closed");
    expect(led.owed.find((o) => o.item === "engine")?.status).toBe("open");
    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 30_000);

  test("WS5 #1: crossed-over post-swipe standing cast session (rph.view + handoffWindow + 2 off-turn stretches) auto-heals at a table while a genuine stretch error reports real error text instead of 'it was stopped'", async () => {
    let authorStep = 0;
    let directorStep = 0;
    let refereeStep = 0;
    let wrenStep = 0;
    let orinStep = 0;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;
    let wrenId = "";
    let orinId = "";
    let wrenSwipeReq = "";
    let refereeWrenRes: { tool: string; error: boolean; text: string } | undefined;
    let refereeOrinRes: { tool: string; error: boolean; text: string } | undefined;
    let authorListenRes: { tool: string; error: boolean; text: string } | undefined;

    const gbed = await openGracefulShippedBed({
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are one person of the story:")) {
          if (text.includes("Orin Dale")) {
            orinStep += 1;
            return { pieces: [], end: { error: "400: Synthetic cast stretch fault on Orin" } };
          }
          wrenStep += 1;
          if (wrenStep === 1) return words("Wren Turn 1: the headland bell is clear.");
          if (wrenStep === 2) return words("Wren Turn 2: mist rises over the rocks.");
          if (wrenStep === 3) return words("Wren off-turn 1: coiled the harbor rope.");
          if (wrenStep === 4) return words("Wren off-turn 2: checked the storm shutters.");
          wrenSwipeReq = text;
          return words("Wren auto-healed at play/quay: I kept the watch and hold the brass key.");
        }
        if (text.includes("You lead a table the way someone leads a game for friends.")) {
          refereeStep += 1;
          if (refereeStep === 1) {
            return call(
              "window",
              {
                make: {
                  name: "play/quay",
                  life: "turn",
                  members: [
                    { who: `@character:${wrenId}`, as: "writer" },
                    { who: `@character:${orinId}`, as: "writer" },
                    { who: "@author", as: "reader" },
                  ],
                  parts: [{ name: "scene", text: "Low fog rolls along the stone quay after the swipe." }],
                },
              },
              "ws5-1-make-quay",
            );
          }
          if (refereeStep === 2) {
            return call("say", { to: "play/quay", text: "Wren, report your watch after the swipe.", hear: [`@character:${wrenId}`], wait: true }, "ws5-1-say-wren");
          }
          if (refereeStep === 3) {
            refereeWrenRes = toolResultsOf(req).find((r) => r.tool === "say");
            return call("say", { to: "play/quay", text: "Orin, what did you hear on the jetty?", hear: [`@character:${orinId}`], wait: true }, "ws5-1-say-orin");
          }
          if (refereeStep === 4) {
            refereeOrinRes = toolResultsOf(req).find((r) => r.tool === "say");
            return words("Table play/quay closed: Wren answered cleanly; Orin failed with an error.");
          }
          return words("Table closed.");
        }
        if (text.includes("You are the director of this story:")) {
          directorStep += 1;
          if (directorStep === 1) {
            return call("delegate", { agent: "director", for: "referee", brief: "Referee play/quay with Wren and Orin." }, "ws5-1-del-ref");
          }
          return words("Director received referee report for play/quay.");
        }
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          if (narratorStep === 1) return words("Turn one: Wren rings the headland bell.");
          if (narratorStep === 2) return words("Turn two original: mist obscures the quay.");
          return words("Turn two swipe: Wren stands steady at the stone quay with the brass key.");
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          return words(`Keeper recorded turn ${keeperStep}.`);
        }
        if (text.includes("You are the Clerk:")) {
          clerkStep += 1;
          return words(`Clerk reconciled turn ${clerkStep}.`);
        }
        authorStep += 1;
        // Turn 1: talk to Wren, write & release.
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Turn 1 watch check.</intent>\nWorkflow: scene." },
              { call: "workflow", args: { name: "scene" }, id: "ws5-1-wf1" },
              { call: "say", args: { to: `@character:${wrenId}`, text: "TURN1_WREN_MARKER check the headland bell.", wait: true }, id: "ws5-1-t1-wren" },
            ],
          };
        }
        if (authorStep === 2) return call("write_reply", { part: "p1", brief: "Write Turn 1 with Wren." }, "ws5-1-wr1");
        if (authorStep === 3) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "ws5-1-rel1" },
              { call: "say", args: { to: "@keeper", text: "Record Turn 1.", for: "owed", wait: false }, id: "ws5-1-k1" },
              { call: "say", args: { to: "@clerk", text: "Reconcile Turn 1.", for: "owed", wait: false }, id: "ws5-1-c1" },
            ],
          };
        }
        if (authorStep === 4) return words("Turn 1 closed.");
        // Turn 2 (will be swiped): talk to Wren, write & release.
        if (authorStep === 5) {
          return {
            pieces: [
              { text: "<intent>Turn 2 mist check.</intent>\nWorkflow: scene." },
              { call: "workflow", args: { name: "scene" }, id: "ws5-1-wf2" },
              { call: "say", args: { to: `@character:${wrenId}`, text: "SWIPED_T2_WREN_MARKER report the mist.", wait: true }, id: "ws5-1-t2-wren" },
            ],
          };
        }
        if (authorStep === 6) return call("write_reply", { part: "p1", brief: "Write Turn 2 original." }, "ws5-1-wr2");
        if (authorStep === 7) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "ws5-1-rel2" },
              { call: "say", args: { to: "@keeper", text: "Record Turn 2.", for: "owed", wait: false }, id: "ws5-1-k2" },
              { call: "say", args: { to: "@clerk", text: "Reconcile Turn 2.", for: "owed", wait: false }, id: "ws5-1-c2" },
            ],
          };
        }
        if (authorStep === 8) return words("Turn 2 closed.");
        // Turn 2 Swipe (production table):
        if (authorStep === 9) {
          return {
            pieces: [
              { text: "<intent>Swipe Turn 2 at a table.</intent>\nWorkflow: production." },
              { call: "workflow", args: { name: "production" }, id: "ws5-1-wf3" },
              {
                call: "window",
                args: {
                  make: {
                    name: "outline",
                    life: "turn",
                    parts: [
                      { name: "end", text: "Wren reports cleanly at play/quay." },
                      { name: "b01", text: `tabletop\n@character:${wrenId} and @character:${orinId} at play/quay.` },
                    ],
                  },
                },
                id: "ws5-1-out3",
              },
              { call: "say", args: { to: `@character:${orinId}`, text: "Follow up on the jetty report.", wait: false }, id: "ws5-1-orin-async" },
            ],
          };
        }
        if (authorStep === 10) {
          return {
            pieces: [
              { call: "listen", args: { until: [`@character:${orinId}`] }, id: "ws5-1-listen-orin" },
              { call: "say", args: { to: "@director", text: "Play beat b01 at play/quay with Wren and Orin.", wait: true }, id: "ws5-1-dir3" },
            ],
          };
        }
        if (authorStep === 11) {
          authorListenRes = toolResultsOf(req).find((r) => r.tool === "listen");
          return call("write_reply", { part: "p1", beats: ["b01"], brief: "Write Turn 2 swipe at play/quay." }, "ws5-1-wr3");
        }
        if (authorStep === 12) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "ws5-1-rel3" },
              { call: "say", args: { to: "@keeper", text: "Record Turn 2 swipe.", for: "owed", wait: false }, id: "ws5-1-k3" },
              { call: "say", args: { to: "@clerk", text: "Reconcile Turn 2 swipe.", for: "owed", wait: false }, id: "ws5-1-c3" },
            ],
          };
        }
        return words("Swipe turn closed.");
      }, 64),
    });

    try {
      const seeded = await gbed.current.app.writes.run((db) => {
        const w = addCharacter(db, USER, CHAT, "Wren Hale", Date.now());
        pinCasting(db, USER, w.id, "principal", { chat: CHAT, now: Date.now() });
        const o = addCharacter(db, USER, CHAT, "Orin Dale", Date.now());
        pinCasting(db, USER, o.id, "principal", { chat: CHAT, now: Date.now() });
        return { w, o };
      });
      wrenId = seeded.w.id;
      orinId = seeded.o.id;

      const waitSettled = async (genId: string) => {
        const turn = await gbed.until("turn row settled", () => {
          const run = gbed.current.turns.runs.byGeneration(USER, genId);
          const row = run === null ? null : gbed.current.turns.store.user(USER).turn(run.turn);
          return row !== null && row.status !== "open" && gbed.current.turns.runs.ofChat(USER, CHAT).length === 0 ? row : null;
        });
        await gbed.until("keeper and clerk owed jobs done", async () => {
          const list = await gbed.current.turns.harness.jobs.list({ user: USER, chat: CHAT });
          return (
            list.jobs.some((j) => j.agent === "keeper" && j.owed === true && j.scope.turn === turn.id && j.state === "done") &&
            list.jobs.some((j) => j.agent === "clerk" && j.owed === true && j.scope.turn === turn.id && j.state === "done")
          );
        });
        await gbed.current.turns.ledger.settled();
        return turn;
      };

      // Turn 1 & Turn 2:
      gbed.host.send(CHAT, "Check the headland bell.");
      const g1 = await gbed.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
      expect(g1.error).toBeNull();
      const t1 = await waitSettled(g1.generationId!);

      gbed.host.send(CHAT, "Check the mist on the rocks.");
      const g2 = await gbed.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
      expect(g2.error).toBeNull();
      const t2 = await waitSettled(g2.generationId!);

      // Housekeeping now -> By hand (writes handoffWindow pi.reset + rph.input + rph.window):
      const handRes = await gbed.current.page<{ results: { key: string; action: string }[] }>(
        "POST",
        `/api/v1/chats/${CHAT}/sessions/housekeeping`,
        { how: "hand", preview: false },
      );
      expect(handRes.status).toBe(200);

      // Run 2 off-turn stretches on `character:<wrenId>`:
      for (const [idx, text] of [
        [1, "OFF_TURN_ONE_MARKER coil the harbor rope."],
        [2, "OFF_TURN_TWO_MARKER check the storm shutters."],
      ] as const) {
        const started = await gbed.current.turns.harness.jobs.start(
          { user: USER, chat: CHAT, session: `off-wren-${idx}` },
          { agent: "character", plays: wrenId, brief: text },
        );
        expect("refused" in started).toBe(false);
        if ("refused" in started) throw new Error(`off-turn job refused: ${JSON.stringify(started)}`);
        await gbed.until(`off-turn job ${idx} done`, async () => (await gbed.current.turns.harness.jobs.get(USER, started.id))?.state === "done");
      }

      // Close the app, then mutate `rph.sqlite` offline into the exact 1.2.2.4.11 crossed-over broken cross-conversation fork state:
      // - `s1` (`t1`) marked as pre-patch `rph.view` (`conversation: undefined` + `rph.view` entry)
      // - `s2` (`t2`) mutated with `handoffWindow` `last` entry (`conversation: undefined`)
      // - `C_fork` forked from `C_orig` at `s2.last`, leaving `sOff1` on `C_orig` past `C_fork`'s fork point and `sOff2` on `C_fork`!
      const chats = new TreeChats(gbed.current.app.db, gbed.current.app.writes, gbed.current.app.paths.files);
      const folders = chats.folders(USER, CHAT);
      expect(folders).not.toBeNull();
      const rphDbPath = join(gbed.current.app.paths.files, CHATS_FOLDER, folders!.character, folders!.chat, SESSION_DATABASE);
      await gbed.stop();

      const rphDb = new Database(rphDbPath);
      try {
        const wrenKey = `character:${wrenId}`;
        const readDoc = (kind: string, keyValue: string) => {
          const doc = rphDb.query<{ id: number }, [string, string]>("SELECT id FROM documents WHERE kind = ? AND key_value = ? ORDER BY created_at DESC LIMIT 1").get(kind, keyValue);
          if (!doc) throw new Error(`Missing durable doc ${kind}:${keyValue}`);
          const rev = rphDb.query<{ seq: number; content: string }, [number]>("SELECT seq, content FROM document_revisions WHERE document_id = ? ORDER BY seq DESC LIMIT 1").get(doc.id);
          if (!rev) throw new Error(`Missing revision for ${kind}:${keyValue}`);
          return { docId: doc.id, seq: rev.seq, data: JSON.parse(rev.content) as Record<string, unknown> };
        };
        const writeDoc = (docId: number, seq: number, data: Record<string, unknown>) => {
          rphDb.run("UPDATE document_revisions SET content = ? WHERE document_id = ? AND seq = ?", [JSON.stringify(data), docId, seq]);
        };

        const idxDoc = readDoc("rph.standing", wrenKey);
        const stretches = idxDoc.data.stretches as string[];
        expect(stretches.length).toBeGreaterThanOrEqual(5);
        const [s1Id, s2Id, sHandoffId, sOff1Id, sOff2Id] = stretches as [string, string, string, string, string];
        const s1Doc = readDoc("rph.stretch", s1Id);
        const s2Doc = readDoc("rph.stretch", s2Id);
        const sHandoffDoc = readDoc("rph.stretch", sHandoffId);
        const sOff1Doc = readDoc("rph.stretch", sOff1Id);
        const sOff2Doc = readDoc("rph.stretch", sOff2Id);
        expect(sHandoffDoc.data.handoff).toBe(true);
        const keyDoc = readDoc("rph.key", `standing:${wrenKey}`);
        const cOrig = Number(keyDoc.data.id);

        // Find entries on `cOrig` to locate `s1`'s `rph.said`, `handoffWindow`'s `rph.window`, and `sOff2`'s entries.
        const entries = rphDb
          .query<{ id: number; head: number | null; commit_seq: number; record: string }, [number]>("SELECT id, head, commit_seq, record FROM entries WHERE conversation_id = ? ORDER BY id ASC")
          .all(cOrig)
          .map((e) => {
            const parsed = JSON.parse(e.record) as { kind?: string; entry?: { kind?: string }; [k: string]: unknown };
            return { ...e, parsed, entryKind: parsed.entry?.kind ?? parsed.kind ?? "" };
          });
        const s1Said = entries.find((e) => e.entryKind === "rph.said" && e.id >= Number(s1Doc.data.from) && e.id <= Number(s1Doc.data.last));
        const handoffWinId = Number(sHandoffDoc.data.last);
        const handoffWin = entries.find((e) => e.id === handoffWinId && e.entryKind === "rph.window");
        expect(s1Said).toBeDefined();
        expect(handoffWin).toBeDefined();

        // Allocate fresh record_ids via durable_metadata.
        const meta = rphDb.query<{ next_id: string; next_seq: number }, []>("SELECT next_id, next_seq FROM durable_metadata WHERE singleton = 1").get()!;
        let nextId = Number(meta.next_id);
        let nextSeq = meta.next_seq;
        const allocId = (type: "conversation" | "entry") => {
          const id = nextId++;
          rphDb.run("INSERT INTO record_ids (id, record_type) VALUES (?, ?)", [id, type]);
          return id;
        };

        // 1. Convert `s1`'s `rph.stretch` marker into an earlier-build `rph.view` entry pointing at `s1Said.id` and clear `s1.conversation` so `isEarlierBuild === true`.
        const s1Marker = entries.find((e) => e.entryKind === "rph.stretch" && e.id >= Number(s1Doc.data.from) && e.id <= Number(s1Doc.data.last));
        expect(s1Marker).toBeDefined();
        const viewRecord =
          s1Marker!.parsed.entry !== undefined
            ? { ...s1Marker!.parsed, entry: { ...(s1Marker!.parsed.entry as Record<string, unknown>), kind: "rph.view", data: { items: [{ e: s1Said!.id, i: 0 }] } } }
            : { ...s1Marker!.parsed, kind: "rph.view", data: { items: [{ e: s1Said!.id, i: 0 }] } };
        rphDb.run("UPDATE entries SET record = ? WHERE id = ?", [JSON.stringify(viewRecord), s1Marker!.id]);
        delete s1Doc.data.conversation;
        writeDoc(s1Doc.docId, s1Doc.seq, s1Doc.data);

        // 2. Simulate 1.2.2.4.11 `handoffWindow` mutating `s2.last` onto `handoffWin.id` (removing the separate handoff stretch and clearing `s2.conversation`).
        s2Doc.data.last = handoffWin!.id;
        delete s2Doc.data.conversation;
        writeDoc(s2Doc.docId, s2Doc.seq, s2Doc.data);

        // 3. Create `cFork` forked from `cOrig` at `handoffWin.id` (BEFORE `sOff1`!), leave `sOff1` on `cOrig`, and move `sOff2` entries onto `cFork`.
        const cFork = allocId("conversation");
        const origConv = JSON.parse(
          rphDb.query<{ record: string }, [number]>("SELECT record FROM conversations WHERE id = ?").get(cOrig)!.record,
        ) as Record<string, unknown>;
        const forkConv = {
          ...origConv,
          id: cFork,
          parentConversationId: cOrig,
          forkAfterEntryId: handoffWin!.id,
        };
        rphDb.run("INSERT INTO conversations (id, owner_conversation_id, owner_task_id, record) VALUES (?, NULL, NULL, ?)", [cFork, JSON.stringify(forkConv)]);
        const sOff2From = Number(sOff2Doc.data.from);
        const sOff2Last = Number(sOff2Doc.data.last);
        rphDb.run("UPDATE entries SET conversation_id = ? WHERE conversation_id = ? AND id >= ? AND id <= ?", [cFork, cOrig, sOff2From, sOff2Last]);
        for (const row of rphDb.query<{ id: number; record: string }, [number]>("SELECT id, record FROM entries WHERE conversation_id = ?").all(cFork)) {
          const rec = JSON.parse(row.record) as Record<string, unknown>;
          rec.conversationId = cFork;
          rphDb.run("UPDATE entries SET record = ? WHERE id = ?", [JSON.stringify(rec), row.id]);
        }

        sOff1Doc.data.turn = "";
        sOff1Doc.data.base = s2Id;
        sOff1Doc.data.conversation = cOrig;
        writeDoc(sOff1Doc.docId, sOff1Doc.seq, sOff1Doc.data);

        sOff2Doc.data.turn = "";
        sOff2Doc.data.base = s2Id;
        sOff2Doc.data.replayed = [sOff1Id];
        sOff2Doc.data.conversation = cFork;
        writeDoc(sOff2Doc.docId, sOff2Doc.seq, sOff2Doc.data);

        keyDoc.data.id = cFork;
        writeDoc(keyDoc.docId, keyDoc.seq, keyDoc.data);

        idxDoc.data.stretches = [s1Id, s2Id, sOff1Id, sOff2Id];
        idxDoc.data.conversations = [cOrig, cFork];
        writeDoc(idxDoc.docId, idxDoc.seq, idxDoc.data);

        rphDb.run("UPDATE durable_metadata SET next_id = ?, next_seq = ? WHERE singleton = 1", [String(nextId), nextSeq + 1]);
      } finally {
        rphDb.close();
      }

      // Reopen on the mutated 1.2.2.4.11 broken SQLite DB and swipe Turn 2!
      await gbed.reopen();
      const gSwipe = await gbed.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type: "swipe", message: t2.message! });
      expect(gSwipe.error).toBeNull();
      expect(gSwipe.reply?.content).toContain("Wren stands steady at the stone quay");
      await waitSettled(gSwipe.generationId!);

      // 1. Wren auto-healed cleanly across C_orig/C_fork and ran at `play/quay`!
      expect(directorStep).toBeGreaterThanOrEqual(2);
      expect(refereeStep).toBeGreaterThanOrEqual(4);
      expect(wrenStep).toBe(5);
      expect(refereeWrenRes?.error).toBe(false);
      expect(refereeWrenRes?.text).toContain("Wren auto-healed at play/quay");
      expect(wrenSwipeReq).toContain("TURN1_WREN_MARKER");
      expect(wrenSwipeReq).toContain("OFF_TURN_ONE_MARKER");
      expect(wrenSwipeReq).toContain("OFF_TURN_TWO_MARKER");
      expect(wrenSwipeReq).not.toContain("SWIPED_T2_WREN_MARKER");

      // 2. Orin's genuine stretch failure reported the real error text in both waited `say` and `said_failed` (NEVER falsely "it was stopped")!
      expect(orinStep).toBeGreaterThanOrEqual(1);
      expect(refereeOrinRes?.text).toContain("Synthetic cast stretch fault on Orin");
      expect(refereeOrinRes?.text).not.toContain("it was stopped");
      expect(authorListenRes?.text).toContain("The work your words to");
      expect(authorListenRes?.text).toContain("it failed");
      expect(authorListenRes?.text).toContain("Synthetic cast stretch fault on Orin");
      expect(authorListenRes?.text).not.toContain("it was stopped");
      expect(await gbed.current.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
    } finally {
      await gbed.close();
    }
  }, 45_000);

  test("WS5 #2: reader on >6,000-token cast_query/story_query JSON (>300-char args) doors cleanly without ENAMETOOLONG, enforces confinement, reads pretty-printed lines, and works from character and ensemble sessions", () => runWithBed(async (bed) => {
    let authorStep = 0;
    let narratorStep = 0;
    let wrenStep = 0;
    let ensembleStep = 0;
    let readerRuns = 0;
    let wrenId = "";
    let adaId = "";
    let bramId = "";
    let storyDoorPath = "";
    let castDoorPath = "";
    let outsideReadRefusal = "";
    let outsideFindRefusal = "";
    let grepHitLine = 0;
    let readerFileReadParams: string[] = [];
    let authorStoryAnswer = "";
    let authorCastAnswer = "";
    let wrenSelfAnswer = "";
    let ensembleSelfAnswer = "";

    // Track per-reader call count by system+user brief signature.
    const readerStepByBrief = new Map<string, number>();

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\ntools:\n  readerMinTokens: 0\n  readerInlineTokens: 6000\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are handed a question and the texts it is about.")) {
          const firstUser = req.messages.find((m) => m.role === "user");
          const briefText = typeof firstUser?.content === "string" ? firstUser.content : JSON.stringify(firstUser?.content ?? "");
          const step = (readerStepByBrief.get(briefText) ?? 0) + 1;
          readerStepByBrief.set(briefText, step);
          if (step === 1) readerRuns += 1;

          // Extract the exact handed `cache/given/...` path from the door outline in the reader's prompt (trim trailing punctuation/brackets).
          const pathMatch =
            /`((?:turns\/|sessions\/|workspace\/)[^`]+\/cache\/given\/[^`]+)`/.exec(briefText) ??
            /((?:turns\/|sessions\/|workspace\/)[^\s`"')<>\]\n]+\/cache\/given\/[^\s`"')<>\]\n]+)/.exec(briefText);
          const handedPath = (pathMatch?.[1] ?? "").replace(/[.,;\]]+$/, "");

          if (briefText.includes("Which beat mentions the copper astrolabe?")) {
            storyDoorPath = handedPath;
            const fileReadTool = req.tools.find((t) => t.name === "file_read");
            const props = (fileReadTool?.parameters as { properties?: Record<string, unknown> } | undefined)?.properties ?? {};
            readerFileReadParams = Object.keys(props);
            if (step === 1) {
              // Probe confinement: try reading outside AND finding outside its handed `cache/given/` path!
              return {
                pieces: [
                  { call: "file_read", args: { path: "@shipped/ALL-AGENTS.md" }, id: "ws5-2-out-read" },
                  { call: "file_find", args: { by: "list", path: "persistent-workspace" }, id: "ws5-2-out-find" },
                ],
              };
            }
            if (step === 2) {
              const res = toolResultsOf(req);
              outsideReadRefusal = res.find((r) => r.tool === "file_read")?.text ?? "";
              outsideFindRefusal = res.find((r) => r.tool === "file_find")?.text ?? "";
              return call("file_find", { by: "grep", path: handedPath, pattern: "copper astrolabe" }, "ws5-2-story-grep");
            }
            if (step === 3) {
              const grepRes = toolResultsOf(req).find((r) => r.tool === "file_find")?.text ?? "";
              const lineMatch = /:(\d+):/.exec(grepRes) ?? /\bline\s+(\d+)\b/i.exec(grepRes);
              grepHitLine = Number(lineMatch?.[1] ?? 0);
              return call("file_read", { path: handedPath, how: "part", start: Math.max(1, grepHitLine - 2), end: grepHitLine + 2 }, "ws5-2-story-part");
            }
            const partText = toolResultsOf(req).find((r) => r.tool === "file_read")?.text ?? "";
            return words(`Found in pretty-printed story JSON at line ${grepHitLine}: ${partText.includes("copper astrolabe") ? "Wren hid the copper astrolabe beneath the winch." : "missing"}`);
          }

          if (briefText.includes("Which cast memory mentions the silver compass?")) {
            castDoorPath = handedPath;
            if (step === 1) return call("file_find", { by: "grep", path: handedPath, pattern: "silver compass" }, "ws5-2-cast-grep");
            if (step === 2) {
              const grepRes = toolResultsOf(req).find((r) => r.tool === "file_find")?.text ?? "";
              const lineMatch = /:(\d+):/.exec(grepRes) ?? /\bline\s+(\d+)\b/i.exec(grepRes);
              const ln = Number(lineMatch?.[1] ?? 1);
              return call("file_read", { path: handedPath, how: "part", start: Math.max(1, ln - 2), end: ln + 2 }, "ws5-2-cast-part");
            }
            const partText = toolResultsOf(req).find((r) => r.tool === "file_read")?.text ?? "";
            return words(`Cast memory confirmed: ${partText.includes("silver compass") ? "Wren pocketed the silver compass at dusk." : "missing"}`);
          }

          if (briefText.includes("What memory mentions the iron lantern?")) {
            if (step === 1 && handedPath !== "") {
              return call("file_find", { by: "grep", path: handedPath, pattern: "iron lantern" }, "ws5-2-wren-grep");
            }
            const resText = step === 1 ? briefText : (toolResultsOf(req).find((r) => r.tool === "file_find")?.text ?? "");
            return words(`Wren reader confirmed: ${resText.includes("iron lantern") ? "Wren lit the iron lantern on the jetty." : "missing"}`);
          }

          if (briefText.includes("What memory mentions the brass bell?")) {
            if (step === 1 && handedPath !== "") {
              return call("file_find", { by: "grep", path: handedPath, pattern: "brass bell" }, "ws5-2-ens-grep");
            }
            const resText = step === 1 ? briefText : (toolResultsOf(req).find((r) => r.tool === "file_find")?.text ?? "");
            return words(`Ensemble reader confirmed: ${resText.includes("brass bell") ? "Ada tolled the brass bell before the squall." : "missing"}`);
          }

          return words("Reader answered.");
        }

        if (text.includes("You are one person of the story:")) {
          wrenStep += 1;
          if (wrenStep === 1) {
            return call("self_read", { part: "memories", question: "What memory mentions the iron lantern?" }, "ws5-2-wren-self");
          }
          wrenSelfAnswer = toolResultsOf(req).find((r) => r.tool === "self_read")?.text ?? "";
          return words(`Wren answered from reader: ${wrenSelfAnswer}`);
        }

        if (text.includes("Your tools act for one member at a time:")) {
          ensembleStep += 1;
          if (ensembleStep === 1) {
            return call("self_read", { who: "Ada Vance", part: "memories", question: "What memory mentions the brass bell?" }, "ws5-2-ens-self");
          }
          ensembleSelfAnswer = toolResultsOf(req).find((r) => r.tool === "self_read")?.text ?? "";
          return words(`Ensemble answered from reader: ${ensembleSelfAnswer}`);
        }

        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          if (narratorStep === 1) return words("The harbor log opens for the evening watch.");
          return words("The harbor log confirms the copper astrolabe, the silver compass, the iron lantern, and the brass bell.");
        }
        if (text.includes("You are the keeper:")) return words("Keeper recorded the turn.");
        if (text.includes("You are the Clerk:")) return words("Clerk reconciled the turn.");

        authorStep += 1;
        // Turn 0 (seed turn so our 65 beats + 65 Wren memories + 65 Ada memories stand cleanly on the chat's live path):
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Open the evening watch log.</intent>\nWorkflow: line." },
              { call: "workflow", args: { name: "line" }, id: "ws5-2-wf0" },
              { call: "write_reply", args: { part: "p1", brief: "Open the harbor log." }, id: "ws5-2-wr0" },
            ],
          };
        }
        if (authorStep === 2) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "ws5-2-rel0" },
              { call: "say", args: { to: "@keeper", text: "Record Turn 0.", for: "owed", wait: false }, id: "ws5-2-k0" },
            ],
          };
        }
        if (authorStep === 3) return words("Turn 0 closed.");
        // Turn 1: `story_query` (>6,000-token pretty JSON + `question:`), `cast_query` (>300-char `who: string[]` + `question:`), plus character & ensemble `self_read(question:)`:
        if (authorStep === 4) {
          return {
            pieces: [
              { text: "<intent>Verify large JSON reader dooring and cast/ensemble readers.</intent>\nWorkflow: scene." },
              { call: "workflow", args: { name: "scene" }, id: "ws5-2-wf" },
              {
                call: "story_query",
                args: { part: "beat", question: "Which beat mentions the copper astrolabe?" },
                id: "ws5-2-sq",
              },
            ],
          };
        }
        if (authorStep === 5) {
          authorStoryAnswer = toolResultsOf(req).find((r) => r.tool === "story_query")?.text ?? "";
          const manyWho = Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? wrenId : "Ada Vance"));
          expect(JSON.stringify(manyWho).length).toBeGreaterThan(300);
          return call(
            "cast_query",
            { who: manyWho, part: "perceptions", question: "Which cast memory mentions the silver compass?" },
            "ws5-2-cq",
          );
        }
        if (authorStep === 6) {
          authorCastAnswer = toolResultsOf(req).find((r) => r.tool === "cast_query")?.text ?? "";
          return {
            pieces: [
              { call: "say", args: { to: `@character:${wrenId}`, text: "Check your memories for the iron lantern.", wait: true }, id: "ws5-2-say-wren" },
              { call: "say", args: { to: "@ensemble:harbor-watch", text: "Ada Vance, check your memories for the brass bell.", wait: true }, id: "ws5-2-say-ens" },
            ],
          };
        }
        if (authorStep === 7) return call("write_reply", { part: "p1", brief: "Write the harbor log confirmation." }, "ws5-2-wr");
        if (authorStep === 8) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "ws5-2-rel" },
              { call: "say", args: { to: "@keeper", text: "Record Turn 1.", for: "owed", wait: false }, id: "ws5-2-k1" },
            ],
          };
        }
        return words("Turn closed.");
      }, 64),
    });
    await playsWorld(b, world());

    const longPlaceFilter = `harbor-watch-quay-section-${"north-breakwater-".repeat(18)}`;
    const seeded = await b.app.writes.run((db) => {
      const w = addCharacter(db, USER, CHAT, "Wren Hale", Date.now());
      pinCasting(db, USER, w.id, "principal", { chat: CHAT, now: Date.now() });
      const a = addCharacter(db, USER, CHAT, "Ada Vance", Date.now());
      pinCasting(db, USER, a.id, "supporting", { chat: CHAT, now: Date.now() });
      const br = addCharacter(db, USER, CHAT, "Bram Cole", Date.now());
      pinCasting(db, USER, br.id, "supporting", { chat: CHAT, now: Date.now() });
      return { w, a, br };
    });
    wrenId = seeded.w.id;
    adaId = seeded.a.id;
    bramId = seeded.br.id;

    // Play Turn 0, then record >6,000 tokens of story beats and >6,000 tokens of memories for Wren and Ada directly onto `t0.id` so every query sees them on the live chat path!
    b.host.send(CHAT, "Open the harbor log.");
    const g0 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(g0.error).toBeNull();
    const t0 = await settledTurn(b, g0.generationId!);
    await waitOwedLanded(b, ["keeper"], t0.id);

    const filler = "Salt spray drifted over the weathered granite seawall while the tide creaked beneath the timber pilings and harbor lanterns swung in steady arcs. ".repeat(10);
    await b.app.writes.run(() => {
      const u = b.turns.store.user(USER);
      const beatOps = Array.from({ length: 65 }, (_, i) => ({
        lane: "story" as const,
        op: "story.write",
        value: {
          part: "beat",
          item: `bt-big-${i}`,
          value: {
            text:
              i === 42
                ? `${filler}Wren hid the copper astrolabe beneath the winch on the lower quay.`
                : `${filler}Routine watch entry ${i} along the breakwater.`,
          },
        },
        by: "keeper",
      }));
      const wrenPercOps = Array.from({ length: 20 }, (_, i) => ({
        lane: "story" as const,
        op: "cast.write",
        value: {
          character: wrenId,
          part: "perception",
          item: `wp-${i}`,
          value: {
            content:
              i === 12
                ? `${filler.repeat(2)}Wren pocketed the silver compass at dusk on the lower stone jetty.`
                : `${filler.repeat(2)}Wren observed tide marker ${i} along the breakwater.`,
          },
        },
        by: "keeper",
      }));
      const wrenMemOps = Array.from({ length: 65 }, (_, i) => ({
        lane: "story" as const,
        op: "cast.write",
        value: {
          character: wrenId,
          part: "memory",
          item: `wm-${i}`,
          value: {
            content:
              i === 37
                ? `${filler}Wren pocketed the silver compass at dusk and lit the iron lantern on the jetty.`
                : `${filler}Wren logged tide watch ${i} at the stone steps.`,
            importance: 0.7,
            strength: 0.8,
          },
        },
        by: "character",
      }));
      const adaMemOps = Array.from({ length: 65 }, (_, i) => ({
        lane: "story" as const,
        op: "cast.write",
        value: {
          character: adaId,
          part: "memory",
          item: `am-${i}`,
          value: {
            content:
              i === 48
                ? `${filler}Ada tolled the brass bell before the squall swept Gannet Harbor.`
                : `${filler}Ada inspected mooring post ${i} along the quay.`,
            importance: 0.7,
            strength: 0.8,
          },
        },
        by: "ensemble",
      }));
      u.record({ kind: "turn", turn: t0.id }, [
        { lane: "story", op: "cast.write", value: { character: adaId, part: "casting", item: `casting:${adaId}`, value: { as: "supporting", group: "Harbor Watch", parked: false } }, by: "author" },
        { lane: "story", op: "cast.write", value: { character: bramId, part: "casting", item: `casting:${bramId}`, value: { as: "supporting", group: "Harbor Watch", parked: false } }, by: "author" },
        ...beatOps,
        ...wrenPercOps,
        ...wrenMemOps,
        ...adaMemOps,
      ]);
    });

    b.host.send(CHAT, "Check the harbor records and ask Wren and the Harbor Watch.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    expect(gen.reply?.content).toContain("copper astrolabe");
    await settledTurn(b, gen.generationId!);

    // 1. Both >300-char raw-JSON queries doored cleanly into short hashed `cache/given/` filenames (zero ENAMETOOLONG)!
    expect(storyDoorPath).toContain("/cache/given/");
    expect(basename(storyDoorPath).length).toBeLessThanOrEqual(120);
    expect(castDoorPath).toContain("/cache/given/");
    expect(basename(castDoorPath).length).toBeLessThanOrEqual(120);
    expect(b.logged.some((l) => `${l.message} ${JSON.stringify(l.fields ?? {})}`.includes("ENAMETOOLONG"))).toBe(false);

    // 2. Pretty-printed JSON matched on a line > 1, reader `file_read` omitted `into` and `question`, and confinement refused both outside paths!
    expect(grepHitLine).toBeGreaterThan(1);
    expect(readerFileReadParams).not.toContain("into");
    expect(readerFileReadParams).not.toContain("question");
    expect(outsideReadRefusal.toLowerCase()).toMatch(/refus|outside|handed|may only|cannot|not allowed/);
    expect(outsideFindRefusal.toLowerCase()).toMatch(/refus|outside|handed|may only|cannot|not allowed/);

    // 3. All four readers (`story_query`, `cast_query`, `character` `self_read`, `ensemble` `self_read`) answered accurately!
    expect(readerRuns).toBe(4);
    expect(authorStoryAnswer).toContain("Wren hid the copper astrolabe beneath the winch.");
    expect(authorCastAnswer).toContain("Wren pocketed the silver compass at dusk.");
    expect(wrenSelfAnswer).toContain("Wren lit the iron lantern on the jetty.");
    expect(ensembleSelfAnswer).toContain("Ada tolled the brass bell before the squall.");
    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 45_000);

  test("WS5 #3: delegated co-writer (for: lore) receives live briefing:lore-map and delegated editor receives reply:part on shipped folder definitions", () => runWithBed(async (bed) => {
    let authorStep = 0;
    let loreCoWriterReq = "";
    let editorReq = "";
    let narratorStep = 0;

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You were started to look into the lore for someone of the company.")) {
          loreCoWriterReq = text;
          return words("Lore review: the Headland lantern burns seal oil and rotates every twelve seconds.");
        }
        if (text.includes("A draft has been written, and before it goes to the player you read it.")) {
          editorReq = text;
          return words("Editor review: Part p1 lands cleanly and matches Bram's clipped harbor cadence.");
        }
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          return words('"Oil holds till dawn," Bram mutters, tapping the brass lantern glass.');
        }
        if (text.includes("You are the keeper:")) return words("Keeper recorded the turn.");
        if (text.includes("You are the Clerk:")) return words("Clerk reconciled the turn.");

        authorStep += 1;
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Check harbor lore with co-writer and edit draft with editor.</intent>\nWorkflow: scene." },
              { call: "workflow", args: { name: "scene" }, id: "ws5-3-wf" },
              {
                call: "window",
                args: {
                  make: {
                    name: "outline",
                    life: "turn",
                    parts: [{ name: "b01", text: "told\n@character:Bram checks the headland lantern glass." }],
                  },
                },
                id: "ws5-3-out",
              },
              {
                call: "window",
                args: { make: { name: "told", life: "turn", parts: [{ name: "b01", text: "Bram wiped salt spray off the brass lantern glass." }] } },
                id: "ws5-3-told",
              },
              { call: "delegate", args: { agent: "co-writer", for: "lore", brief: "Inspect the harbor lore map for the headland lantern.", wait: true }, id: "ws5-3-cw" },
            ],
          };
        }
        if (authorStep === 2) {
          return call("write_reply", { part: "p1", beats: ["b01"], brief: "Write Bram checking the headland lantern glass." }, "ws5-3-wr");
        }
        if (authorStep === 3) {
          return call("delegate", { agent: "editor", brief: "Review draft part p1 against Bram's voice and beat b01.", wait: true }, "ws5-3-ed");
        }
        if (authorStep === 4) {
          return call("reply_release", {}, "ws5-3-rel");
        }
        return words("Turn closed.");
      }, 32),
    });
    await playsWorld(b, world());

    // Attach a live World Info book to the chat and seed Bram with speech voice lines!
    b.db.run("INSERT INTO world_books (id, name, user_id) VALUES (?, ?, ?)", "wb-ws5-harbor", "Harbor Almanac", USER);
    b.db.run(
      "INSERT INTO world_book_entries (id, world_book_id, uid, key, content, comment) VALUES (?, ?, ?, ?, ?, ?)",
      "wbe-ws5-lantern",
      "wb-ws5-harbor",
      "1",
      JSON.stringify(["lantern"]),
      "The brass headland lantern burns seal oil and rotates every twelve seconds.",
      "Headland lantern",
    );
    b.db.run("UPDATE chats SET metadata = ? WHERE id = ?", JSON.stringify({ chat_world_book_ids: ["wb-ws5-harbor"] }), CHAT);

    const bram = await b.app.writes.run((db) => {
      const c = addCharacter(db, USER, CHAT, "Bram", Date.now());
      pinCasting(db, USER, c.id, "principal", { chat: CHAT, now: Date.now() });
      writeBase(db, { user: USER, chat: CHAT, turn: null, by: "author", agent: "author", now: Date.now() }, c.id, { lines: "Clipped harbor cadence, blunt consonants." }, {});
      return c;
    });
    await b.app.writes.run(() => {
      const u = b.turns.store.user(USER);
      const tSeed = u.beginTurn({ chat: CHAT, kind: "new" });
      u.record({ kind: "turn", turn: tSeed.id }, [
        { lane: "story", op: "cast.write", value: { character: bram.id, part: "casting", item: `casting:${bram.id}`, value: { as: "principal", group: null, parked: false } }, by: "author" },
      ]);
      u.tieTurn(tSeed.id, { message: "m-greeting", hash: contentId(GREETING).hash, date: Date.now() });
    });

    b.host.send(CHAT, "I look up toward the headland lantern as Bram checks the glass.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    expect(gen.reply?.content).toContain("Oil holds till dawn");
    await settledTurn(b, gen.generationId!);

    expect(narratorStep).toBe(1);
    // 1. Delegated `co-writer` (`for: lore`) received live `briefing:lore-map`!
    expect(loreCoWriterReq).toContain("Headland lantern");
    expect(loreCoWriterReq).not.toContain("briefing:lore-map (missing)");

    // 2. Delegated `editor` received live `reply:part` (`p1`, beat `b01`, told text, and Bram's speech voice)!
    expect(editorReq).toContain("## What the part p1 stands on");
    expect(editorReq).toContain("### b01 (told)");
    expect(editorReq).toContain("Bram wiped salt spray off the brass lantern glass.");
    expect(editorReq).toContain("### How Bram speaks");
    expect(editorReq).toContain("Clipped harbor cadence, blunt consonants.");
    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 30_000);

  test("WS5 #4: standing author turn:start extracts the real player message over post-history <critical_guidance> and Housekeeping By hand preserves post-update open-scene piece items on a tree_carried chat", () => runWithBed(async (bed) => {
    let authorStep = 0;
    let wrenStep = 0;
    let narratorStep = 0;
    let wrenId = "";
    const authorTurnStarts: string[] = [];

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are one person of the story:")) {
          wrenStep += 1;
          return words(`Wren reply ${wrenStep}: the foghorn bell has a hairline crack near the rim.`);
        }
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          return words(`Turn ${narratorStep} reply: Wren taps the cracked foghorn bell.`);
        }
        if (text.includes("You are the keeper:")) return words("Keeper recorded the turn.");
        if (text.includes("You are the Clerk:")) return words("Clerk reconciled the turn.");

        authorStep += 1;
        // Capture `# This turn` whenever the newest user message carries a fresh `turn:start` block.
        const lastMsg = req.messages.at(-1);
        const lastText =
          lastMsg?.role === "user"
            ? typeof lastMsg.content === "string"
              ? lastMsg.content
              : JSON.stringify(lastMsg.content).replaceAll("\\n", "\n")
            : "";
        const startIdx = lastText.indexOf("# This turn");
        if (startIdx !== -1) {
          const saidIdx = lastText.indexOf("## Said to you since you last worked", startIdx);
          authorTurnStarts.push(saidIdx >= 0 ? lastText.slice(startIdx, saidIdx) : lastText.slice(startIdx));
        }

        const stepInTurn = ((authorStep - 1) % 4) + 1;
        if (stepInTurn === 1) {
          return {
            pieces: [
              { text: `<intent>Play turn step ${authorStep}.</intent>\nWorkflow: line.` },
              { call: "workflow", args: { name: "line" }, id: `ws5-4-wf-${authorStep}` },
              { call: "say", args: { to: `@character:${wrenId}`, text: `Check the foghorn bell (${authorStep}).`, wait: true }, id: `ws5-4-wren-${authorStep}` },
            ],
          };
        }
        if (stepInTurn === 2) {
          return call("write_reply", { part: "p1", brief: `Write Wren tapping the bell (${authorStep}).` }, `ws5-4-wr-${authorStep}`);
        }
        if (stepInTurn === 3) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: `ws5-4-rel-${authorStep}` },
              { call: "say", args: { to: "@keeper", text: `Record turn (${authorStep}).`, for: "owed", wait: false }, id: `ws5-4-k-${authorStep}` },
            ],
          };
        }
        return words("Turn closed.");
      }, 36),
    });
    await playsWorld(b, world());

    const wren = await b.app.writes.run((db) => {
      const c = addCharacter(db, USER, CHAT, "Wren Hale", Date.now());
      pinCasting(db, USER, c.id, "principal", { chat: CHAT, now: Date.now() });
      return c;
    });
    wrenId = wren.id;

    // Configure preset with a post-history `role: "user"` `<critical_guidance>` block AFTER `chat_history`!
    b.host.presets.set(PRESET, {
      id: PRESET,
      name: "Lamp",
      blocks: [
        { id: "b-main", name: "Main", role: "system", content: "You narrate a lighthouse on Gannet Rock, one scene at a time." },
        { id: "b-history", name: "Chat History", role: "system", content: "", marker: "chat_history" },
        { id: "b-post", name: "Critical Guidance", role: "user", content: `<critical_guidance>${"Never break formatting rules. ".repeat(200)}</critical_guidance>` },
      ],
    });

    // Turn 1 (pre-update):
    b.host.send(CHAT, "I ask Wren whether the foghorn bell is cracked.");
    const g1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(g1.error).toBeNull();
    const t1 = await settledTurn(b, g1.generationId!);
    await waitOwedLanded(b, ["keeper"], t1.id);

    // Seed `tree_carried` crossing row strictly AFTER Turn 1 and BEFORE Turn 2!
    const updateAt = Date.now() + 1;
    await b.app.writes.run((db) => {
      db.run(
        "INSERT OR REPLACE INTO tree_carried (user, level, scope_key, key_json, value_json, at) VALUES (?, 'chat', ?, '\"legacy\"', 'true', ?)",
        [USER, CHAT, updateAt],
      );
      db.run("UPDATE turn_run SET received = ? WHERE user = ? AND turn = ?", [updateAt - 10_000, USER, t1.id]);
    });

    // Turn 2 (post-update) opens a post-update scene `sc-post-bell`!
    b.host.send(CHAT, "I follow Wren into the lantern room to inspect the crack.");
    const g2 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(g2.error).toBeNull();
    const t2 = await settledTurn(b, g2.generationId!);
    await waitOwedLanded(b, ["keeper"], t2.id);
    await b.app.writes.run((db) => {
      db.run("UPDATE turn_run SET received = ? WHERE user = ? AND turn = ?", [updateAt + 10_000, USER, t2.id]);
      b.turns.store.user(USER).record({ kind: "turn", turn: t2.id }, [
        { lane: "story", op: "story.write", value: { part: "scene", item: "sc-post-bell", value: { title: "Lantern Room Inspection", who: ["Wren Hale"] } }, by: "keeper" },
      ]);
    });

    // 1. Standing `author` `turn:start` extracted BOTH real player messages and NEVER `<critical_guidance>`!
    expect(authorTurnStarts.length).toBeGreaterThanOrEqual(2);
    expect(authorTurnStarts[0]).toContain("## The player's message");
    expect(authorTurnStarts[0]).toContain("I ask Wren whether the foghorn bell is cracked.");
    expect(authorTurnStarts[0]).not.toContain("<critical_guidance>");
    expect(authorTurnStarts[1]).toContain("## The player's message");
    expect(authorTurnStarts[1]).toContain("I follow Wren into the lantern room to inspect the crack.");
    expect(authorTurnStarts[1]).not.toContain("<critical_guidance>");

    // 2. Housekeeping preview & By hand on a `tree_carried` chat clears pre-update Turn 1 (`piece:<t1>`)
    //    while PRESERVING post-update open-scene Turn 2 (`piece:<t2>` / `scene:sc-post-bell`) with 0 model calls!
    const preview = await b.page<HousekeepingPreviewReply>("GET", `/api/v1/chats/${CHAT}/sessions/housekeeping`);
    expect(preview.status).toBe(200);
    const wrenPlan = preview.body.sessions.find((s) => s.key === `character:${wrenId}`);
    expect(wrenPlan).toBeDefined();
    expect(wrenPlan!.handPieces).toContain(`piece:${t1.id}`);
    expect(wrenPlan!.handPieces).not.toContain(`piece:${t2.id}`);
    expect(wrenPlan!.handItems.some((n) => n.startsWith(`piece:${t2.id}`))).toBe(false);
    expect(wrenPlan!.handItems).not.toContain("scene:sc-post-bell");

    const reqsBeforeHand = b.model.requests.length;
    const handRes = await b.page<{ results: { key: string; action: string }[] }>(
      "POST",
      `/api/v1/chats/${CHAT}/sessions/housekeeping`,
      { how: "hand", preview: false },
    );
    expect(handRes.status).toBe(200);
    expect(b.model.requests.length).toBe(reqsBeforeHand);

    // Turn 3 after By-hand housekeeping runs cleanly on both standing Author and Wren!
    b.host.send(CHAT, "Wren, does the crack run through the bronze?");
    const g3 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(g3.error).toBeNull();
    const t3 = await settledTurn(b, g3.generationId!);
    await waitOwedLanded(b, ["keeper"], t3.id);
    expect(wrenStep).toBe(3);
    expect(narratorStep).toBe(3);
    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 35_000);

  test("4.04 #13: parallel pure read host tools run concurrently with bounded multi-character cast_query reader payload, and discarded stopped-turn folders stay hidden from agents while active turn folders work", () => runWithBed(async (bed) => {
    const stopPrompt = "Begin an initial harbor check that will be stopped before release.";
    const livePrompt = "Start fresh and check the harbor world, cast dossiers, and story record.";
    let seedAuthorStep = 0;
    let stoppedAuthorStep = 0;
    let liveAuthorStep = 0;
    let keeperStep = 0;
    let narratorStep = 0;

    let stoppedSession = "";
    let stoppedTurnId = "";
    let stoppedTurnFolder = "";
    let stoppedNotePath = "";
    let stoppedFileWriteError: boolean | undefined;
    let stoppedReady = false;
    const stopHold = gate();

    let activeSession = "";
    let activeTurnId = "";
    let activeTurnFolder = "";
    let activeNotePath = "";

    let stoppedReadRes: { tool: string; error: boolean; text: string } | undefined;
    let stoppedGrepRes: { tool: string; error: boolean; text: string } | undefined;
    let stoppedListRes: { tool: string; error: boolean; text: string } | undefined;
    let activeReadRes: { tool: string; error: boolean; text: string } | undefined;
    let activeGrepRes: { tool: string; error: boolean; text: string } | undefined;

    let readersEntered = 0;
    const threeReadersBarrier = gate();
    let castReaderBrief = "";
    let castReaderHandedPath = "";
    let keeperQueryResults: { tool: string; error: boolean; text: string }[] = [];

    let bRef!: TurnBed;

    const latestRun = () => {
      const [row] = bRef.turns.runs.ofChat(USER, CHAT).filter(run => run.finished === null);
      if (!row) throw new Error("expected a generation still awaiting its reply");
      const turnRow = bRef.turns.store.user(USER).turn(row.turn);
      if (turnRow === null) throw new Error(`missing turn row for ${row.turn}`);
      return { session: row.session, turn: row.turn, folder: turnFolderName(turnRow.depth + 1, row.turn) };
    };

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\ntools:\n  readerMinTokens: 0\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);

        // Parallel `reader` sub-runs for `cast_query`, `world_query`, and `story_query`:
        if (text.includes("You are a reader. You answer one question from the texts you are handed")) {
          const firstUser = req.messages.find((m) => m.role === "user");
          const briefText =
            firstUser === undefined
              ? ""
              : typeof firstUser.content === "string"
                ? firstUser.content
                : JSON.stringify(firstUser.content).replaceAll("\\n", "\n");
          const pathMatch = /(sessions\/[^\s"'`\n]+cache\/given\/[^\s"'`\n]+\.md)/.exec(briefText);
          const handedPath = pathMatch?.[1] ?? "";

          if (briefText.includes("What do Rowan, Tamsin, and Cormac want?")) {
            castReaderBrief = briefText;
            castReaderHandedPath = handedPath;
          }

          readersEntered += 1;
          if (readersEntered === 3) threeReadersBarrier.open();
          const readerReply = briefText.includes("What do Rowan, Tamsin, and Cormac want?")
            ? "Rowan wants to repair the tide gauge, Tamsin wants to chart the outer shoal, and Cormac wants to seal the cistern hatch."
            : briefText.includes("What places are in the world?")
              ? "World check: the harbor places are listed cleanly."
              : briefText.includes("What story beats exist?")
                ? "Story check: the lantern glass was wiped before dusk and the skiff returned at low water."
                : "Reader answered.";
          return {
            pieces: [
              { hold: threeReadersBarrier },
              { text: readerReply },
            ],
          };
        }

        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          if (keeperStep === 1) {
            // Emit all three pure read-only host tools (`parallel: true`) in ONE assistant response!
            return {
              pieces: [
                {
                  call: "cast_query",
                  args: { who: ["Rowan", "Tamsin", "Cormac"], how: "whole", question: "What do Rowan, Tamsin, and Cormac want?" },
                  id: "t13-par-cast",
                },
                {
                  call: "world_query",
                  args: { at: "thornbury", depth: 1, question: "What places are in the world?" },
                  id: "t13-par-world",
                },
                {
                  call: "story_query",
                  args: { part: "beat", question: "What story beats exist?" },
                  id: "t13-par-story",
                },
              ],
            };
          }
          if (keeperStep === 2) {
            keeperQueryResults = toolResultsOf(req);
            return words("Parallel read checks complete: Rowan repairs the tide gauge, Tamsin charts the outer shoal, and Cormac seals the cistern hatch.");
          }
          return words("Keeper recorded the turn.");
        }

        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          return words("Rowan steadies the tide gauge while Tamsin marks the shoal chart and Cormac bolts the cistern hatch.");
        }
        if (text.includes("You are the Clerk:")) return words("Clerk reconciled the turn.");

        // Standing Author:
        if (!text.includes(stopPrompt) && !text.includes(livePrompt)) {
          seedAuthorStep += 1;
          if (seedAuthorStep === 1) {
            return {
              pieces: [
                { text: "<intent>Open the harbor log.</intent>\nWorkflow: line." },
                { call: "workflow", args: { name: "line" }, id: "t13-wf-seed" },
                { call: "write_reply", args: { part: "p1", brief: "Open the evening watch log." }, id: "t13-wr-seed" },
              ],
            };
          }
          if (seedAuthorStep === 2) {
            return call("reply_release", {}, "t13-rel-seed");
          }
          return words("Seed turn closed.");
        }
        if (!text.includes(livePrompt)) {
          stoppedAuthorStep += 1;
          if (stoppedAuthorStep === 1) {
            const run = latestRun();
            stoppedSession = run.session;
            stoppedTurnId = run.turn;
            stoppedTurnFolder = run.folder;
            stoppedNotePath = `sessions/${stoppedSession}/turns/${stoppedTurnFolder}/scratch/aborted-draft.md`;
            return {
              pieces: [
                { text: "<intent>Draft notes in the turn folder before pausing.</intent>\nWorkflow: scene." },
                { call: "workflow", args: { name: "scene" }, id: "t13-wf-stop" },
                { call: "file_write", args: { path: stoppedNotePath, op: "write", text: "STOPPED_TURN_ARTIFACT_991\n" }, id: "t13-fw-stop" },
              ],
            };
          }
          if (stoppedAuthorStep === 2) {
            stoppedFileWriteError = toolResultsOf(req).find((r) => r.tool === "file_write")?.error;
            stoppedReady = true;
          }
          return {
            pieces: [
              { hold: stopHold },
              { text: "Unreached after stop." },
            ],
          };
        }

        // Turn 2 (subsequent live turn after Turn 1 stopped unreleased):
        liveAuthorStep += 1;
        if (liveAuthorStep === 1) {
          const run = latestRun();
          activeSession = run.session;
          activeTurnId = run.turn;
          activeTurnFolder = run.folder;
          activeNotePath = `sessions/${activeSession}/turns/${activeTurnFolder}/scratch/live-note.md`;
          return {
            pieces: [
              { text: "<intent>Write live turn note and verify folder visibility plus parallel read queries.</intent>\nWorkflow: scene." },
              { call: "workflow", args: { name: "scene" }, id: "t13-wf-live" },
              { call: "file_write", args: { path: activeNotePath, op: "write", text: "ACTIVE_TURN_MARKER_404\n" }, id: "t13-fw-live" },
            ],
          };
        }
        if (liveAuthorStep === 2) {
          return {
            pieces: [
              { call: "file_read", args: { path: stoppedNotePath }, id: "t13-read-stopped" },
              { call: "file_find", args: { by: "grep", path: "sessions", pattern: "STOPPED_TURN_ARTIFACT_991", glob: "*.md" }, id: "t13-grep-stopped" },
              { call: "file_find", args: { by: "list", path: `sessions/${stoppedSession}/turns/${stoppedTurnFolder}` }, id: "t13-list-stopped" },
              { call: "file_read", args: { path: activeNotePath }, id: "t13-read-active" },
              { call: "file_find", args: { by: "grep", path: `sessions/${activeSession}/turns/${activeTurnFolder}`, pattern: "ACTIVE_TURN_MARKER_404" }, id: "t13-grep-active" },
            ],
          };
        }
        if (liveAuthorStep === 3) {
          const res = toolResultsOf(req);
          const byIdx = (tool: string, occ: number) => res.filter((r) => r.tool === tool)[occ];
          stoppedReadRes = byIdx("file_read", 0);
          activeReadRes = byIdx("file_read", 1);
          stoppedGrepRes = byIdx("file_find", 0);
          stoppedListRes = byIdx("file_find", 1);
          activeGrepRes = byIdx("file_find", 2);
          return call("say", { to: "@keeper", text: "Check cast dossiers, world places, and story beats in parallel.", wait: true }, "t13-say-keeper");
        }
        if (liveAuthorStep === 4) {
          return call("write_reply", { part: "p1", brief: "Write Rowan, Tamsin, and Cormac working at the harbor." }, "t13-wr");
        }
        if (liveAuthorStep === 5) {
          return call("reply_release", {}, "t13-rel");
        }
        return words("Turn closed.");
      }, 48),
    });
    bRef = b;
    await playsWorld(b, world());

    // Seed three generic invented characters with large carried files, bases, and verbose lists on a tied seed turn:
    const longBase = "A detailed harbor watch dossier covering sea routes, moorings, and weather logs. ".repeat(35).trim();
    const longImported = "Old carried harbor ledger note from an earlier season. ".repeat(140);
    const longPerception = "A lengthy scene transcript describing lantern signals along the outer breakwater. ".repeat(10);
    const wants: Record<string, string> = {
      Rowan: "Rowan wants to repair the tide gauge.",
      Tamsin: "Tamsin wants to chart the outer shoal.",
      Cormac: "Cormac wants to seal the cistern hatch.",
    };
    const seededChars = await b.app.writes.run((db) => {
      return (["Rowan", "Tamsin", "Cormac"] as const).map((name) => {
        const c = addCharacter(db, USER, CHAT, name, Date.now());
        pinCasting(db, USER, c.id, "principal", { chat: CHAT, now: Date.now() });
        writeBase(db, { user: USER, chat: CHAT, turn: null, by: "author", agent: "author", now: Date.now() }, c.id, { seed: longBase }, {});
        return c;
      });
    });
    // Play Turn 0 so our seeded beats and cast records stand cleanly on the chat's live path:
    b.host.send(CHAT, "Open the harbor log for the evening watch.");
    const gSeed = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gSeed.error).toBeNull();
    const tSeed = await settledTurn(b, gSeed.generationId!);

    await b.app.writes.run(() => {
      const u = b.turns.store.user(USER);
      const ops: Array<Parameters<typeof u.record>[1][number]> = [
        { lane: "story", op: "story.write", value: { part: "beat", item: "bt-t13-1", value: { text: "The lantern glass was wiped before dusk." } }, by: "keeper" },
        { lane: "story", op: "story.write", value: { part: "beat", item: "bt-t13-2", value: { text: "The harbor skiff returned at low water." } }, by: "keeper" },
      ];
      for (const c of seededChars) {
        ops.push(
          { lane: "story", op: "cast.write", value: { character: c.id, part: "casting", item: `casting:${c.id}`, value: { as: "principal", group: null, parked: false } }, by: "author" },
          { lane: "story", op: "cast.write", value: { character: c.id, part: "mind", item: `want:${c.id}`, value: { kind: "want", text: wants[c.name]! } }, by: "author" },
          { lane: "story", op: "cast.write", value: { character: c.id, part: "mind", item: `imported:${c.id}:ledger.md`, value: { kind: "imported", file: "ledger.md", text: longImported, entity: c.id, filed: false } }, by: "author" },
        );
        for (let i = 0; i < 12; i += 1) {
          ops.push({
            lane: "story",
            op: "cast.write",
            value: { character: c.id, part: "perception", item: `perc:${c.id}:${i}`, value: { of: tSeed.id, reach: "whole", moment: `Watch ${i + 1}`, content: `[${i + 1}] ${longPerception}` } },
            by: "keeper",
          });
        }
        for (let i = 0; i < 10; i += 1) {
          ops.push({
            lane: "story",
            op: "cast.write",
            value: { character: c.id, part: "history", item: `hist:${c.id}:${i}`, value: { text: `Season log entry ${i + 1} for ${c.name}.` } },
            by: "keeper",
          });
        }
        for (let i = 0; i < 15; i += 1) {
          ops.push({
            lane: "story",
            op: "cast.write",
            value: { character: c.id, part: "knowledge", item: `know:${c.id}:${i}`, value: { text: `Harbor fact ${i + 1} known to ${c.name}.` } },
            by: "keeper",
          });
        }
      }
      u.record({ kind: "turn", turn: tSeed.id }, ops);
    });

    // --- Part A: Run an attempt that writes into its turn folder and stops unreleased via POST /stop ---
    b.host.send(CHAT, stopPrompt);
    const gStoppedPromise = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    await b.until("stopped turn attempt wrote its turn-folder file and paused before release", () => stoppedReady);
    expect(stoppedFileWriteError).toBe(false);
    expect(stoppedTurnId).not.toBe("");

    const stopRes = await b.page<{ stopped: boolean }>("POST", `/api/v1/chats/${CHAT}/turns/${stoppedTurnId}/stop`);
    expect(stopRes.status).toBe(200);
    expect(stopRes.body.stopped).toBe(true);
    stopHold.open();
    const gStopped = await gStoppedPromise;
    expect(gStopped.reply?.content ?? "").toBe("");
    await b.until("stopped turn to leave active chat runs", () => b.turns.runs.ofChat(USER, CHAT).length === 0);
    expect(gStopped.stopped).toBeTrue();
    expect(b.turns.store.user(USER).path(CHAT).some((e) => e.turn === stoppedTurnId)).toBe(false);

    // Forensic file from the discarded stopped turn still exists on disk:
    const chats = new TreeChats(b.app.db, b.app.writes, b.app.paths.files);
    const folders = chats.folders(USER, CHAT);
    expect(folders).not.toBeNull();
    const chatDiskDir = join(b.app.paths.files, CHATS_FOLDER, folders!.character, folders!.chat);
    await expect(access(join(chatDiskDir, stoppedNotePath))).resolves.toBeNull();

    // --- Part B: Subsequent live turn verifies hidden stopped turn folder, active turn folder, parallel read tools & bounded multi-character cast_query ---
    b.host.send(CHAT, livePrompt);
    const gLive = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gLive.error).toBeNull();
    expect(gLive.reply?.content).toContain("Rowan steadies the tide gauge");
    await settledTurn(b, gLive.generationId!);

    // 1. Parallel pure read-only host tools (`cast_query`, `world_query`, `story_query`) executed concurrently (`parallel: true`):
    //    Reader #1 and #2 hold on `threeReadersBarrier` until reader #3 enters; serial execution would deadlock here.
    expect(readersEntered).toBe(3);
    expect(keeperQueryResults).toHaveLength(3);
    expect(keeperQueryResults.every((r) => r.error === false)).toBe(true);
    expect(keeperQueryResults.find((r) => r.tool === "cast_query")?.text).toContain("Rowan wants to repair the tide gauge");
    expect(keeperQueryResults.find((r) => r.tool === "world_query")?.text).toContain("World check");
    expect(keeperQueryResults.find((r) => r.tool === "story_query")?.text).toContain("Story check");

    // 2. Multi-character `cast_query({ who: [...], question: "..." })` handed a bounded payload to `reader`:
    const castPayloadText =
      castReaderHandedPath !== ""
        ? await readFile(join(chatDiskDir, castReaderHandedPath), "utf8")
        : castReaderBrief;
    expect(castPayloadText.length).toBeLessThan(85_000);
    expect(castPayloadText).toContain("boundedHint");
    expect(castPayloadText).toContain("Multi-character cast_query bounded large carried files");
    expect(castPayloadText).toContain('"truncated": true');
    expect(castPayloadText).toContain('"omitted"');
    expect(castPayloadText).toContain('"perceptions": 7');
    expect(castPayloadText).toContain('"history": 5');
    expect(castPayloadText).toContain('"knowledge": 5');
    expect(castPayloadText).toContain("Rowan wants to repair the tide gauge.");
    expect(castPayloadText).toContain("Tamsin wants to chart the outer shoal.");
    expect(castPayloadText).toContain("Cormac wants to seal the cistern hatch.");

    // 3. Discarded stopped turn's `sessions/.../turns/<stopped-turn>/` folder is hidden from agents' `file_read` / `file_find` (`places.unreached`),
    //    while the active turn's own folder works normally!
    expect(activeTurnId).not.toBe(stoppedTurnId);
    expect(stoppedReadRes?.error).toBe(true);
    expect(stoppedReadRes?.text).not.toContain("STOPPED_TURN_ARTIFACT_991");
    expect(stoppedGrepRes?.text).not.toContain(stoppedTurnFolder);
    expect(stoppedGrepRes?.text).not.toContain("STOPPED_TURN_ARTIFACT_991");
    expect(stoppedGrepRes?.text).not.toContain("aborted-draft.md");
    expect(stoppedListRes?.text).not.toContain("aborted-draft.md");

    expect(activeReadRes?.error).toBe(false);
    expect(activeReadRes?.text).toContain("ACTIVE_TURN_MARKER_404");
    expect(activeGrepRes?.error).toBe(false);
    expect(activeGrepRes?.text).toContain("live-note.md");
    expect(activeGrepRes?.text).toContain("ACTIVE_TURN_MARKER_404");

    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 35_000);

  test("4.05 #14: shipped reader defaults short-circuit small question reads inline with zero reader sub-agents spawned", () => runWithBed(async (bed) => {
    let authorStep = 0;
    let keeperStep = 0;
    let readerCalls = 0;
    let keeperReadResult: { tool: string; error: boolean; text: string } | undefined;

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are a reader. You answer one question from the texts you are handed")) {
          readerCalls += 1;
          return words("Reader should not have been spawned for a small answer.");
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          if (keeperStep === 1) {
            return call(
              "story_query",
              { part: "beat", question: "What happened to the harbor lantern?" },
              "t14-small-story-q",
            );
          }
          if (keeperStep === 2) {
            keeperReadResult = toolResultsOf(req).find((r) => r.tool === "story_query");
            return words("Keeper read the short story beat directly without spawning a reader.");
          }
          return words("Keeper recorded the turn.");
        }
        if (text.includes("You are the narrator of this chat:")) {
          return words("The brass harbor lantern glows steadily above the stone breakwater.");
        }
        if (text.includes("You are the Clerk:")) return words("Clerk reconciled the turn.");

        authorStep += 1;
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Check the short beat record under shipped reader defaults.</intent>\nWorkflow: scene." },
              { call: "workflow", args: { name: "scene" }, id: "t14-wf" },
              { call: "say", args: { to: "@keeper", text: "Check what happened to the harbor lantern.", wait: true }, id: "t14-say-keeper" },
            ],
          };
        }
        if (authorStep === 2) {
          return call("write_reply", { part: "p1", brief: "Write the harbor lantern glowing above the breakwater." }, "t14-wr");
        }
        if (authorStep === 3) {
          return call("reply_release", {}, "t14-rel");
        }
        return words("Turn closed.");
      }, 32),
    });
    await playsWorld(b, world());

    // Seed one short story beat well under the shipped `tools.readerMinTokens: 2500` threshold.
    b.host.send(CHAT, "Check the harbor lantern.");
    const gSeed = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gSeed.error).toBeNull();
    const tLive = await settledTurn(b, gSeed.generationId!);

    // Zero reader sub-agents spawned; keeper received the short story_query result directly inline.
    expect(readerCalls).toBe(0);
    expect(keeperReadResult?.error).toBe(false);
    expect(keeperReadResult?.text).not.toContain("read what you asked about");
    const detail = await b.page<{ trace: { event: { kind: string; operation?: string } }[] }>("GET", `/api/v1/chats/${CHAT}/turns/${tLive.id}`);
    expect(detail.status).toBe(200);
    const readerStarts = detail.body.trace.filter((rec) => rec.event.kind === "agent_started" && rec.event.operation === "reader");
    expect(readerStarts).toHaveLength(0);
    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 30_000);

  test("4.08 #15: urgent owner steer wakes parked author listen before busy director finishes, and narrator window_write(window: reply) prose survives closing commentary", () => runWithBed(async (bed) => {
    const directorHold = gate();
    const STEER_DIRECTIVE = "Keep the harbor lantern lit and move straight to the quay.";
    const REAL_PROSE = "Rain glints across the slate quay while the brass harbor lantern swings steadily over the water.";
    const CLOSING_SUMMARY = "Summary: I drafted the opening part via window_write on reply and confirmed continuity.";

    let authorStep = 0;
    let directorStarted = false;
    let directorHoldOpened = false;
    let narratorStep = 0;
    let authorWokeBeforeDirector = false;
    let authorSteerReqText = "";
    let authorListenRes: { tool: string; error: boolean; text: string } | undefined;
    let narratorWindowWriteRes: { tool: string; error: boolean; text: string } | undefined;

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are the director of this story:")) {
          directorStarted = true;
          return {
            pieces: [
              { hold: directorHold },
              { text: "Director finished staging the quay after the reply was already underway." },
            ],
          };
        }
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          if (narratorStep === 1) {
            return call("window_write", { window: "reply", part: "opening", text: REAL_PROSE }, "t15-ww-opening");
          }
          narratorWindowWriteRes = toolResultsOf(req).find((r) => r.tool === "window_write");
          return words(CLOSING_SUMMARY);
        }
        if (text.includes("You are the keeper:")) return words("Keeper recorded the turn.");
        if (text.includes("You are the Clerk:")) return words("Clerk reconciled the turn.");

        authorStep += 1;
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Stage the quay arrival and listen for director.</intent>\nWorkflow: scene." },
              { call: "workflow", args: { name: "scene" }, id: "t15-wf" },
              { call: "say", args: { to: "@director", text: "Stage the quay arrival before we write.", wait: false }, id: "t15-say-director" },
            ],
          };
        }
        if (authorStep === 2) {
          return call("listen", { from: ["@director"] }, "t15-listen-director");
        }
        if (authorStep === 3) {
          authorWokeBeforeDirector = !directorHoldOpened;
          authorSteerReqText = text;
          authorListenRes = toolResultsOf(req).find((r) => r.tool === "listen");
          return call(
            "write_reply",
            { part: "opening", brief: "Write the harbor lantern scene on the slate quay following the owner's steer." },
            "t15-write-reply",
          );
        }
        if (authorStep === 4) {
          return call("reply_release", {}, "t15-release");
        }
        return words("Turn closed.");
      }, 32),
    });
    await playsWorld(b, world());

    try {
      b.host.send(CHAT, "I step onto the wet stones toward the harbor quay.");
      const genPromise = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });

      await b.until("author parked in listen while director is still busy", async () => {
        if (!directorStarted) return false;
        const views = await b.turns.harness.sessions.standing(USER, CHAT);
        return views.find((v) => v.key === "author")?.state === "listening";
      });

      const activeRun = b.turns.runs.ofChat(USER, CHAT)[0];
      expect(activeRun).toBeDefined();

      // Send urgent owner steer over the HTTP route while @director is still gated and busy.
      const steerRes = await b.page<{ done: boolean }>("POST", `/api/v1/chats/${CHAT}/turns/${activeRun!.turn}/say`, {
        text: STEER_DIRECTIVE,
      });
      expect(steerRes.status).toBe(200);
      expect(steerRes.body).toMatchObject({ done: true, receipt: { requested: "say", state: "effective", target: activeRun!.turn } });

      // Turn releases on the owner's steer BEFORE @director finishes!
      const gen = await genPromise;
      expect(gen.error).toBeNull();
      expect(authorWokeBeforeDirector).toBe(true);
      expect(authorListenRes?.error).toBe(false);
      expect(authorSteerReqText).toContain(STEER_DIRECTIVE);

      // @narrator wrote prose via window_write(window: "reply", part: "opening") and ended with closing commentary;
      // the released reply preserves REAL_PROSE and never overwrites it with CLOSING_SUMMARY.
      expect(narratorStep).toBe(2);
      expect(narratorWindowWriteRes?.error).toBe(false);
      expect(gen.reply?.content).toContain(REAL_PROSE);
      expect(gen.reply?.content).not.toContain(CLOSING_SUMMARY);

      // Now release @director and confirm the turn settles cleanly to idle.
      directorHoldOpened = true;
      directorHold.open();
      await settledTurn(b, gen.generationId!);
      expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
    } finally {
      directorHoldOpened = true;
      directorHold.open();
    }
  }), 30_000);

  test("4.09 #16: write_reply without an outline window wakes standing narrator for.part and delivers reply:part voice sheet (Temperament + lines) for on-stage c-* NPC", () => runWithBed(async (bed) => {
    const NPC_NAME = "Bram Kell";
    const NPC_SEED = "Gruff harbor watchman with salt-cured humour and blunt patience.";
    const NPC_LINES = "Short clipped harbor cadence; drops pronouns when annoyed.";

    let authorStep = 0;
    let narratorStep = 0;
    let narratorReqText = "";

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          narratorReqText = text;
          return words('Bram leans over the rain-slicked rail. "Tide\'s turning. Watch your footing."');
        }
        if (text.includes("You are the keeper:")) return words("Keeper recorded the turn.");
        if (text.includes("You are the Clerk:")) return words("Clerk reconciled the turn.");

        authorStep += 1;
        if (authorStep === 1) {
          // Deliberately skip creating an `outline` window and call `write_reply` directly.
          return {
            pieces: [
              { text: "<intent>Wants: direct spoken exchange with Bram on the quay.\nLeaves: the mood.\nScope: one line.\nStory lane: scene continues.\nEngine lane: none.\nNeeds: direct write_reply without outline.</intent>\nWorkflow: line." },
              { call: "workflow", args: { name: "line" }, id: "t16-wf" },
              { call: "write_reply", args: { part: "p1", brief: "Write Bram's warning from the rain-slicked quay rail." }, id: "t16-wr" },
            ],
          };
        }
        if (authorStep === 2) {
          return call("reply_release", {}, "t16-rel");
        }
        return words("Turn closed.");
      }, 32),
    });
    await playsWorld(b, world());

    const bram = await b.app.writes.run((db) => {
      const c = addCharacter(db, USER, CHAT, NPC_NAME, Date.now());
      pinCasting(db, USER, c.id, "principal", { chat: CHAT, now: Date.now() });
      writeBase(
        db,
        { user: USER, chat: CHAT, turn: null, by: "author", agent: "author", now: Date.now() },
        c.id,
        { seed: NPC_SEED, lines: NPC_LINES },
        {},
      );
      return c;
    });
    expect(bram.id).toMatch(/^c-/);

    await b.app.writes.run(() => {
      const u = b.turns.store.user(USER);
      u.record({ kind: "owner", chat: CHAT }, [
        { lane: "story", op: "cast.write", value: { character: bram.id, part: "casting", item: `casting:${bram.id}`, value: { as: "principal", group: null, parked: false } }, by: "author" },
        { lane: "story", op: "story.write", value: { part: "scene", item: "sc-quay-t16", value: { title: "Rain on the Quay", who: [bram.id] } }, by: "keeper" },
      ]);
    });

    b.host.send(CHAT, "I pause by the rail and wait for Bram to speak.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    expect(gen.reply?.content).toContain("Tide's turning.");
    const turn = await settledTurn(b, gen.generationId!);
    await b.turns.ledger.settled();

    // Standing @narrator woke with `purpose: "part"` (`for: "part"`) and received `reply:part`
    // containing the on-stage NPC's voice sheet (`### How Bram Kell speaks`, `Temperament:`, and `lines`),
    // plus preset instructions loaded over `as.session`!
    expect(narratorStep).toBe(1);
    expect(narratorReqText).toContain("You narrate a lighthouse on Gannet Rock, one scene at a time.");
    expect(narratorReqText).toContain(`### How ${NPC_NAME} speaks`);
    expect(narratorReqText).toContain(`Temperament: ${NPC_SEED}`);
    expect(narratorReqText).toContain(NPC_LINES);

    const led = await b.turns.ledger.read(USER, CHAT, turn.id);
    const narratorPiece = led.pieces.find((p) => p.definition === "narrator");
    expect(narratorPiece).toBeDefined();
    expect(narratorPiece?.purpose).toBe("part");
    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 30_000);
});
