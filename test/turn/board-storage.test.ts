// §5.3. Exercise the public Stock factory, signed enrollment and the same
// board handlers over a disposable writer before and after SQLite reopen.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { cp, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHarness } from "rp-harness";
import { SHIPPED_GUIDANCE } from "rp-harness/helpers";
import { createFolderHost, type FolderController, type FolderEnrollment } from "rp-harness/hosts/folder";
import { rigModels, scriptedModel } from "rp-harness/testing/rig";
import { activeIndex } from "../../src/turn/board/active";
import { boardRoutes } from "../../src/turn/board-routes";
import type { BoardBinding } from "../../src/turn/board/binding";
import { digest, requireEvidence } from "../../src/turn/evidence/scope";
import { callRoute } from "../app/call";
import { CHAT, RUN, SESSION, usageBed, USER } from "./usage-rig";

const space = "harbor";
const initial = "g1";
const later = "b🌊".repeat(400);
const message = "12";
const definition = "assistant";
const reply = "a🌊".repeat(400);
const agent = { definition, id: definition + "-1" };
const path = { user: USER, chat: CHAT, session: SESSION };
const params = { run: RUN };

test("signed stock pages recover the exact committed field and late stream on a reopened writer", async () => {
  const b = await usageBed();
  const dir = join(dirname(b.db.filename), "archive");
  const key = randomBytes(32);
  const expires = Date.now() + 100_000;
  const input = {
    ...path, root: SESSION, space, expires, principal: "reader", revision: "one", checkpoint: "step", run: RUN,
    origin: { assignment: "thread", attempt: "first" }, files: [], workflows: [],
  };
  const model = scriptedModel([{ pieces: [{ text: reply }] }, { pieces: [{ text: later }] }], { contextWindow: 128_000, maxTokens: 4000 });
  let current = true;
  let revokeAfterRead = false;
  const pin = () => ({ current: () => current, release() {} });
  async function open(generation = initial, expected = reply) {
    let controller!: FolderController;
    const host = await createFolderHost({ dir, user: USER, durable: true, authority: {
      key, connect(value) { controller = value; },
      registry: () => ({ rev: "one", actions: [], roles: [], predicates: [] }),
      limits: () => ({ rows: 30, bytes: 65536, scan: 64, preview: 128, chunk: 256, nodes: 1000, depth: 30, documentBytes: 65536,
        pieces: 8, observers: 4, graph: 20, inputBytes: 2048, minCheckMs: 100, maxCheckMs: 500, retryMs: 500 }),
      hold: async () => pin(), inventory: async () => pin(),
    } });
    const offline = Object.assign(async () => { throw Error("offline"); }, { preconnect: fetch.preconnect });
    const h = createHarness(host, { fetch: offline, models: {
      agentModel: async () => model.agentModel("off"), models: () => rigModels([model]), ended() {},
    } });
    const stop = new AbortController();
    const index = activeIndex(h.live, USER, 8, stop.signal);
    const grant = async (access: FolderEnrollment["access"]) =>
      controller.enroll({ ...input, generation, access, grant: digest(access) });
    const catalog = await grant({ kind: "summary", target: { space, kind: "run-heads", id: RUN, rev: generation,
      digest: digest(["run-heads", RUN, generation, null, null]) } });
    const binding: BoardBinding = {
      limits: { boardReadBytes: 8192, boardReadRows: 3, traceShownChars: 2 },
      snapshot: async () => ({
        path: catalog.scope.path, current: () => current, asOf: catalog.scope.grant.digest, waitingRev: null,
        active: async () => null, callerGeneration: async () => catalog.scope.generation, project: async () => ({ what: "talk" }),
      }),
      authority: {
        async read(auth, target, signal, call) {
          const { operation: kind, id, rev, field, parts } = target;
          requireEvidence(auth.user === USER && target.session === SESSION && target.chat === CHAT && !target.turn
            && target.run === RUN && id === RUN && rev === generation && target.generation === generation, "forbidden");
          const held = await grant({ kind: target.depth, ...(field && { field }),
            target: { space, kind, id, rev, digest: digest([kind, id, rev, field ?? null, parts ?? null]) } });
          signal.throwIfAborted();
          const result = await held.run(call);
          if (revokeAfterRead) current = false;
          return result;
        },
      },
    };
    const [, , board, whole, range, stream] = boardRoutes({ db: b.db, watches: h.watches, evidence: h.evidence,
      trace: { async legacyFolder() { throw Error("legacy"); } } }, binding);
    return {
      file: await host.durable!.file({ user: USER, chat: CHAT }),
      async damaged(seq: number) {
        const page = await callRoute(whole, { user: USER, params, query: { chat: CHAT, session: SESSION, generation, seqs: String(seq) } });
        expect(page.rows).toEqual([]);
        expect(page.gaps).toMatchObject([{ from: seq, to: seq + 1, reason: "unreadable" }]);
      },
      async send() {
        const sender = { ...input, generation, grant: "write-" + generation, agent, rights: [{ right: "start", state: "yes" }],
          origin: { ...input.origin, session: SESSION, talk: SESSION, run: RUN },
          producer: { session: SESSION, role: "lead", withdrawn: [], parts: [], reads: [] },
          access: { kind: "evidence", action: "record", target: { space, kind: "talk", id: SESSION, rev: RUN,
            digest: digest([SESSION, RUN, definition, message, null]) } } as const };
        const writer = await controller.enroll(sender);
        let seen: string | undefined;
        const unsubscribe = h.live.subscribe({ user: USER }, item => {
          if (item.type === "event" && item.record.event.kind === "call_started") seen = index.next(CHAT)?.view.run;
        });
        await writer.run(() => h.talk!(path, definition, message, {
          progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
        })).finally(unsubscribe);
        expect(seen).toBe(RUN);
        expect(index.next(CHAT)).toBeNull();
      },
      async check() {
        const where = { chat: CHAT, session: SESSION };
        const base = { ...where, generation };
        const given = { user: USER, params };
        const first = await callRoute(board, { ...given, query: where });
        expect(first.runs[0]).toMatchObject({ generation, run: RUN, state: "ended" });
        const rows = [...first.rows];
        let after = first.next;
        while (after) {
          expect(rows.length).toBeLessThan(30);
          const page = await callRoute(board, { ...given, query: { ...where, cursor: after } });
          expect(page.gaps).toEqual([]);
          rows.push(...page.rows);
          after = page.next;
        }
        const end = rows.find(row => row.kind === "call_ended");
        if (!end?.detail || !end.call || !end.attempt || !end.agent) throw Error("missing call");
        const { seq, detail: { rev } } = end;
        const at = await callRoute(whole, { ...given, query: { ...base, seqs: String(seq) } });
        expect(at.rows[0]?.detail).toEqual(end.detail);
        expect(at.rows[0]?.truncated).toContainEqual({ field: "text", ref: end.detail, size: reply.length });
        expect(at.rows[0]?.gist).toBe(expected[0]);
        const field = { ...base, seq, rev, field: "text", from: 0, to: reply.length };
        const chunk = await callRoute(range, { ...given, query: field });
        expect(chunk.next).toBeGreaterThan(0);
        let full = chunk.text ?? "";
        let part = chunk;
        while (part.next !== undefined) {
          expect(part.next).toBeGreaterThan(part.from);
          part = await callRoute(range, { ...given, query: { ...field, from: part.next, cursor: part.cursor! } });
          full += part.text ?? "";
        }
        expect(full).toBe(expected);
        const late = await callRoute(stream, { ...given, query: { ...base, from: 0, to: 6, field: "text",
          agent: end.agent.id, call: end.call, attempt: end.attempt } });
        expect(late.text).toBe(expected.slice(0, 6));
        const missing = await callRoute(whole, { ...given, query: { ...base, seqs: "999" } });
        expect(missing.gaps[0]?.reason).toBe("absent");
        return { seq, detail: end.detail };
      },
      async close() { stop.abort(); try { await h.close(); } finally { await host.close(); } },
    };
  }
  try {
    await cp(SHIPPED_GUIDANCE, join(dir, "files", "defaults"), { recursive: true });
    await cp(join(import.meta.dir, "../../guidance/.agents/assistant"), join(dir, "files", ".agents", definition), { recursive: true });
    await mkdir(join(dir, "files", "chats", "dock", CHAT), { recursive: true });
    await Bun.write(join(dir, "host", "chats", CHAT, "chat.json"), JSON.stringify({ character: "dock", user: USER }));
    await Bun.write(join(dir, "host", "facts.json"), JSON.stringify({ defs: [], values: {} }));
    await Bun.write(join(dir, "host", "tools.json"), JSON.stringify({ tools: [] }));
    const first = await open();
    const result = await first.send().then(first.check).finally(first.close);
    const second = await open();
    try {
      expect(await second.check()).toEqual(result);
      revokeAfterRead = true;
      await expect(second.check()).rejects.toMatchObject({ status: 409 });
    } finally { revokeAfterRead = false; current = true; await second.close(); }
    const newer = await open("g2", later);
    const fresh = await newer.send().then(newer.check).finally(newer.close);
    expect(fresh.seq).toBe(result.seq);
    expect(fresh.detail).not.toEqual(result.detail);
    const restored = await open();
    try { expect(await restored.check()).toEqual(result); } finally { await restored.close(); }
    expect(model.requests).toHaveLength(2);
    // Remove only the indexed summary of the older generation while closed.
    const db = new Database(first.file, { create: false });
    try {
      const changed = db.run(`UPDATE document_revisions SET content='{}'
        WHERE content LIKE ? AND content LIKE '%"call_ended"%'`, ["%" + result.detail.id + "%"]);
      expect(changed.changes).toBe(1);
    } finally { db.close(); }
    const torn = await open();
    try { await torn.damaged(result.seq); } finally { await torn.close(); }
  } finally { await b.close(); }
});
