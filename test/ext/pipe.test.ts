// The extension's pipe and its guards (STANDALONE-PLAN §4.3, §4.4), through the stand-in Lumiverse: a
// registration the extension refuses is answered to the socket it came from, and the one it holds
// stays; and a page's request reaches RPE's API alone. Every name, address and key is invented.

import { describe, expect, test } from "bun:test";
import { startRecoveryWorker } from "../../src/ext/recovery";
import { RecoveryProtocol } from "../../src/app/recovery/protocol";
import { recoveryPage } from "../../src/adapter/lumiverse/recovery-page";
import { hex, recoveryPin, type RecoveryObservation } from "../../src/shared/recovery";
import { RECOVERY, recoveryId, recoveryRoute, signRecovery, type RecoveryAnswer, type RecoveryCommand, type RecoveryIntent, type RecoveryRequest, type RecoveryRoute } from "../../src/shared/recovery-wire";
import { isRecord } from "../../src/shared/json";
import { settle } from "../standin/clock";
import { Rig, RELAY_SESSION, RPE, USER } from "./rig";

const PAGE = "99998888777766665555444433332222";

/** Waits, letting the extension's work run, until `check` gives something. */
async function until<T>(what: string, check: () => T | null | undefined | false): Promise<T> {
  const end = Date.now() + 2_000;
  for (;;) {
    const got = check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`waited two seconds for ${what}`);
    await settle();
  }
}

const said = (m: unknown, rpe: string): boolean => typeof m === "object" && m !== null && "rpe" in m && m.rpe === rpe;

describe("a registration the extension refuses", () => {
  test("is answered to the socket it came from, with why, and the registration the extension holds stays", async () => {
    const rig = await new Rig().start();
    rig.ext.fromFrontend({ rpe: "register", registration: { v: 1, base: "http://192.0.2.7:7860", key: "rpx-elsewhere", connections: ["conn-other"], relay: RELAY_SESSION, build: "test", values: { questionMs: 3_000, logChars: 200 } } }, USER, RELAY_SESSION);
    const refused = await until("the refusal", () => rig.toRpe.find((m) => said(m, "refused")));
    expect(refused).toMatchObject({ rpe: "refused", why: expect.stringContaining("loopback"), missing: [] });
    // RPE's own registration still marks its replies: one on its connection is played by RPE.
    const out = await rig.generate("conn-rpe");
    expect(out.error).toBeNull();
    expect(rig.turns).toHaveLength(1);
  });

  test("is asked nowhere when its address is more than a bare origin on loopback: a path, a query, a fragment or a name in it would aim the confirming call elsewhere", async () => {
    const rig = await new Rig().start();
    const reached: string[] = [];
    rig.lv.servers.set("http://127.0.0.1:11434", async (request) => {
      reached.push(request.url);
      return Response.json({});
    });
    const bases = ["http://127.0.0.1:11434/api/pull#", "http://127.0.0.1:11434?x=", "http://127.0.0.1:11434/#", "http://someone:pw@127.0.0.1:11434"];
    for (const base of bases) rig.ext.fromFrontend({ rpe: "register", registration: { v: 1, base, key: "rpx-elsewhere", connections: ["conn-other"], relay: RELAY_SESSION, build: "test", values: { questionMs: 3_000, logChars: 200 } } }, USER, RELAY_SESSION);
    const refusals = await until("every refusal", () => {
      const got = rig.toRpe.filter((m) => said(m, "refused"));
      return got.length === bases.length ? got : null;
    });
    for (const refused of refusals) expect(refused).toMatchObject({ rpe: "refused", why: expect.stringContaining("bare address") });
    expect(reached).toEqual([]);
  });
});

describe("a page's request", () => {
  test("reaches RPE's API alone: another program, the provider endpoint and the extension's own routes are refused before anything is sent", async () => {
    const rig = await new Rig().start();
    const reached: string[] = [];
    const rpe = rig.lv.servers.get(RPE)!;
    rig.lv.servers.set(RPE, (request) => {
      reached.push(`${request.method} ${new URL(request.url).pathname}`);
      return rpe(request);
    });
    const elsewhere: string[] = [];
    rig.lv.servers.set("http://127.0.0.1:11434", async (request) => {
      elsewhere.push(request.url);
      return Response.json({});
    });
    const answers = new Map<string, unknown>();
    const toRpe = rig.lv.frontends;
    rig.lv.frontends = (m) => {
      if (m.session !== PAGE) return toRpe?.(m) ?? false;
      if (isRecord(m.payload) && m.payload.rpe === "response") answers.set(String(m.payload.id), m.payload);
      return true;
    };
    const refused = {
      absolute: "http://127.0.0.1:11434/api/v1/models",
      schemeless: "//127.0.0.1:11434/api/v1/models",
      provider: "/v1/chat/completions",
      extension: "/api/v1/ext/start",
      steppedOut: "/api/v1/../../v1/models",
      encodedOut: "/api/v1/%2e%2e/%2e%2e/v1/models",
      steppedIn: "/api/v1/chats/../ext/start",
    };
    for (const [id, path] of Object.entries({ ...refused, api: "/api/v1/status" })) rig.ext.fromFrontend({ rpe: "request", id, method: "POST", path, headers: { authorization: "Bearer rpp_page" }, body: "{}" }, USER, PAGE);
    await until("every answer", () => answers.size === Object.keys(refused).length + 1);
    for (const id of Object.keys(refused)) expect({ id, answer: answers.get(id) }).toMatchObject({ id, answer: { status: 400 } });
    // A path of RPE's API reaches RPE, which answers it as it will.
    expect(answers.get("api")).toMatchObject({ status: 404 });
    expect(reached).toEqual(["POST /api/v1/status"]);
    expect(elsewhere).toEqual([]);
  });

  test("a page's answer past 25 MiB fails as Lumiverse fails it: cut as it is read, or refused by its declared length, and told to the page as too large for Lumiverse's proxy", async () => {
    const rig = await new Rig().start();
    const limit = 25 * 1024 * 1024;
    /** `size` bytes of answer in megabyte chunks, its length declared where `declare` says. */
    const answerOf = (size: number, declare: boolean): Response => {
      let sent = 0;
      const chunk = new Uint8Array(1 << 20).fill(97);
      const body = new ReadableStream<Uint8Array>({
        pull(out) {
          const left = size - sent;
          if (left <= 0) return out.close();
          const take = left < chunk.length ? chunk.subarray(0, left) : chunk;
          sent += take.length;
          out.enqueue(take);
        },
      });
      return new Response(body, { headers: { "content-type": "text/plain", ...(declare ? { "content-length": String(size) } : {}) } });
    };
    const rpe = rig.lv.servers.get(RPE)!;
    rig.lv.servers.set(RPE, (request) => {
      const path = new URL(request.url).pathname;
      return path === "/api/v1/streamed" ? Promise.resolve(answerOf(limit + 1, false)) : path === "/api/v1/declared" ? Promise.resolve(answerOf(limit + 1, true)) : rpe(request);
    });
    const answers = new Map<string, unknown>();
    const toRpe = rig.lv.frontends;
    rig.lv.frontends = (m) => {
      if (m.session !== PAGE) return toRpe?.(m) ?? false;
      if (isRecord(m.payload) && m.payload.rpe === "response") answers.set(String(m.payload.id), m.payload);
      return true;
    };
    for (const [id, path] of [["streamed", "/api/v1/streamed"], ["declared", "/api/v1/declared"]] as const) rig.ext.fromFrontend({ rpe: "request", id, method: "GET", path, headers: { authorization: "Bearer rpp_page" } }, USER, PAGE);
    await until("both answers", () => answers.size === 2);
    expect(answers.get("streamed")).toMatchObject({ status: 413, body: expect.stringContaining(`Response too large: more than ${limit} bytes`) });
    expect(answers.get("declared")).toMatchObject({ status: 413, body: expect.stringContaining(`Response too large: ${limit + 1} bytes (max ${limit})`) });
  });
});
describe("independent service recovery", () => {
  async function monitor() {
    const signing = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    const route: RecoveryRoute = {
      base: "https://example.test", user: USER, installation: "installed", scope: "operator",
      publicKey: hex(await crypto.subtle.exportKey("raw", signing.publicKey)), worker: recoveryId(), monitor: recoveryId(), epoch: recoveryId(),
    };
    const state: RecoveryObservation = { revision: "one", boot: "first", checkedAt: 100, service: "running", work: "idle", readiness: "ready", heartbeat: "advancing", maintenance: "none", action: "restart" };
    const service = { count: 0, active: "active" as "inactive" | "active" | "unavailable", allowed: true, connected: true, now: 100 };
    const recorded = new Set<string>();
    const protocol = new RecoveryProtocol(route, {
      async allowed() { return service.allowed; },
      async activeSession(user) { expect(user).toBe(USER); return service.active; },
      async observe() { return { ...state, checkedAt: service.now }; },
      async outcome(id) { return recorded.has(id) ? "recovered" : null; },
      async perform({ admit, id }) {
        if (!await admit({ ...state, checkedAt: service.now })) return "refused";
        expect(await admit(state)).toBe(false);
        recorded.add(id);
        service.count++;
        return "recovered";
      },
    }, { authority: async () => service.allowed ? null : "permission", connected: async () => service.connected, now: () => service.now });
    return { protocol, service, route, state, signing };
  }

  test("the worker uses the sender, ignores client routing and keeps the installed key through a false registration", async () => {
    const { route, signing } = await monitor();
    const rig = await new Rig().start();
    const worker = startRecoveryWorker({
      ...rig.ext,
      host: { extensionInstallationId: route.installation, capabilities: { "frontend-session-routing-v1": 1 } },
      manifest: { identifier: "lumi_rp_engine", rpeRecovery: [await recoveryPin(route)] },
    });
    const replies: { session?: string; user?: string; payload: Record<string, unknown> }[] = [];
    rig.lv.frontends = (m) => {
      if (isRecord(m.payload) && m.payload.recovery === RECOVERY) replies.push({ session: m.session, user: m.user, payload: m.payload });
      return true;
    };
    const send = (document: string, body: object, user = USER) => rig.ext.fromFrontend({ recovery: RECOVERY, ...body }, user, document);
    const next = async () => until("an addressed message", () => replies.shift());
    try {
      send(route.monitor, { kind: "hello", binding: route, epoch: route.epoch });
      const challenge = await next();
      const registered = challenge.payload.route;
      if (!recoveryRoute(registered)) throw new Error("Missing route");
      const body = { kind: "register", route: registered } as const;
      const wrong = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
      send(route.monitor, { kind: "signed", body, signature: await signRecovery(wrong.privateKey, body) });
      const request = { rid: recoveryId(), key: "a".repeat(64), command: { op: "status" } };
      send(PAGE, { kind: "call", request });
      expect((await next()).payload.kind).toBe("fault");
      send(route.monitor, { kind: "signed", body, signature: await signRecovery(signing.privateKey, body) });
      expect(await next()).toMatchObject({ session: route.monitor, user: USER, payload: { kind: "ready" } });
      send(PAGE, { kind: "call", request, user: USER, route: registered }, "other");
      expect(await next()).toMatchObject({ user: "other", session: PAGE, payload: { kind: "fault" } });
      send(PAGE, { kind: "call", request, user: "other", document: route.monitor });
      expect(await next()).toMatchObject({ session: route.monitor, user: USER, payload: { kind: "request", document: PAGE, route: registered } });
    } finally {
      worker.stop();
      rig.running.stop();
    }
  });

  test("a prepared challenge needs the originating key, account session, connection, grants, boot, work and live registration", async () => {
    for (const change of ["same-address", "close", "revoke", "expire", "work", "maintenance", "boot", "inactive", "lost", "new-worker", "unavailable", "active"]) {
      const { protocol, service, route, state } = await monitor();
      const pair = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
      const key = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
      const ask = (command: RecoveryCommand, document = PAGE) => protocol.handle(document, { rid: recoveryId(), key, command });
      const id = recoveryId();
      const prepare = { op: "prepare", id, action: "restart", revision: state.revision, boot: state.boot, worker: route.worker } as const;
      if (change === "unavailable") service.active = "unavailable";
      const response = await ask(prepare);
      if (response.kind !== "prepared") throw new Error(response.kind);
      const other = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
      const confirm = { op: "confirm", id, challenge: response.challenge.nonce, proof: await signRecovery(change === "same-address" ? other.privateKey : pair.privateKey, response.challenge) } as const;
      if (change === "close") protocol.drop(PAGE);
      if (change === "new-worker") protocol.drop();
      if (change === "revoke") service.allowed = false;
      if (change === "expire") service.now = response.challenge.expires;
      if (change === "work") state.work = "busy";
      if (change === "maintenance") state.maintenance = "migration";
      if (change === "boot") state.boot = "second";
      if (change === "inactive") service.active = "inactive";
      if (change === "lost") service.connected = false;
      if (change === "active") expect(await ask(confirm, recoveryId())).toEqual({ kind: "error", reason: "stale" });
      if (change === "unavailable") expect(await ask({ ...prepare, id: recoveryId() }, recoveryId())).toEqual({ kind: "error", reason: "busy" });
      const ok = change === "active" || change === "unavailable";
      expect((await ask(confirm)).kind).toBe(ok ? "outcome" : "error");
      expect((await ask(confirm)).kind).toBe("error");
      expect(service.count).toBe(ok ? 1 : 0);
    }
  });

  test("without RPE HTTP, preflight checks each press, no sign-in data crosses the pipe, lost replies rejoin by id only", async () => {
    const { protocol, service, route, signing } = await monitor();
    const pin = await recoveryPin(route);
    const manifest = { identifier: "lumi_rp_engine", rpeRecovery: [pin] };
    let session: string | null = "signed-in";
    let user = USER;
    const storage: { id: string | null } = { id: null };
    let sent = 0;
    let reads = 0;
    let lose = false;
    let previous: unknown;
    let controller = new AbortController();
    function mount(document: string) {
      let receive: ((message: unknown) => void) | undefined;
      const link = recoveryPage({
        host: { extensionInstallationId: route.installation }, frontendSessionId: document,
        onBackendMessage(handler) { receive = handler; return () => { receive = undefined; }; },
        sendToBackend(payload) {
          expect(JSON.stringify(payload)).not.toContain("signed-in");
          expect(JSON.stringify(payload)).not.toContain("browser-private");
          sent++;
          const { request } = payload as { request: RecoveryRequest };
          void protocol.handle(document, request).then(async (result) => {
            const body: RecoveryAnswer = { kind: "answer", request, result, route, document };
            const signature = await signRecovery(signing.privateKey, body);
            if (previous) receive?.(previous);
            if (lose) { controller.abort(); return; }
            previous = { recovery: RECOVERY, kind: "signed", body, signature };
            receive?.(previous);
            receive?.(previous);
          });
        },
      }, {
        origin: route.base,
        storage: () => ({ getItem: () => storage.id, setItem: (_, id) => { storage.id = id; }, removeItem: () => { storage.id = null; } }),
        async fetch(path, init) {
          expect(init).toMatchObject({ method: "GET", credentials: "same-origin", redirect: "error", cache: "no-store" });
          if (path === "/api/v1/spindle/installed/manifest") return Response.json(manifest);
          expect(path).toBe("/api/auth/get-session");
          reads++;
          return Response.json(session ? { user: { id: user }, session: { id: session, token: "browser-private" } } : null);
        },
      });
      return (intent: RecoveryIntent) => link.ask(intent, 3000, controller.signal);
    }
    const ask = mount(PAGE);
    service.now = Date.now();
    expect((await ask("status")).kind).toBe("status");
    user = "other";
    expect(await ask("prepare")).toEqual({ kind: "error", reason: "authentication" });
    user = USER;
    expect(sent).toBe(1);
    expect((await ask("status")).kind).toBe("status");
    service.active = "inactive";
    expect(await ask("prepare")).toEqual({ kind: "error", reason: "authentication" });
    service.active = "active";
    service.now += 1000;
    expect((await ask("status")).kind).toBe("status");
    expect((await ask("prepare")).kind).toBe("prepared");
    session = null;
    expect(await ask("confirm")).toEqual({ kind: "error", reason: "authentication" });
    expect(sent).toBe(5);
    expect(reads).toBe(7);
    expect(service.count).toBe(0);
    session = "signed-in";
    protocol.drop(PAGE);
    service.now += 1000;
    const fresh = mount(recoveryId());
    expect((await fresh("status")).kind).toBe("status");
    const offer = await fresh("prepare");
    if (offer.kind !== "prepared") throw new Error(offer.kind);
    lose = true;
    expect((await fresh("confirm")).kind).toBe("error");
    expect(storage.id).toBe(offer.challenge.id);
    controller = new AbortController();
    lose = false;
    const reloaded = mount(recoveryId());
    expect(await reloaded("outcome")).toEqual({ kind: "outcome", outcome: "recovered" });
    expect(storage.id).toBeNull();
    expect((await reloaded("confirm")).kind).toBe("error");
    expect(service.count).toBe(1);
  });
});
