// The extension's pipe and its guards (STANDALONE-PLAN §4.3, §4.4), through the stand-in Lumiverse: a
// registration the extension refuses is answered to the socket it came from, and the one it holds
// stays; and a page's request reaches RPE's API alone. Every name, address and key is invented.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { ARRIVED_PATH, CONFIRM_PATH, USER_HEADER, type Registration } from "../../src/adapter/lumiverse/pipe-wire";
import { Relay, RELAY_DEFAULTS } from "../../src/adapter/lumiverse/relay";
import { LumiverseSession } from "../../src/adapter/lumiverse/session";
import { LumiverseSocket } from "../../src/adapter/lumiverse/socket";
import { lineLog, openApp } from "../../src/app/app";
import { acquire, operationRoot } from "../../src/app/recovery/operation";
import { serviceRoutes } from "../../src/app/service-routes";
import { startPipe } from "../../src/ext/pipe";
import { Registrations } from "../../src/ext/registration";
import { startExtension } from "../../src/ext/start";
import { startRecoveryWorker } from "../../src/ext/recovery";
import type { RecoveryService } from "../../src/app/recovery/transport-port";
import { RecoveryProtocol } from "../../src/app/recovery/protocol";
import { recoveryPage } from "../../src/adapter/lumiverse/recovery-page";
import { hex, recoveryAddress, recoveryPin, type RecoveryObservation } from "../../src/shared/recovery";
import { RECOVERY, recoveryId, recoveryRoute, signRecovery, type RecoveryAnswer, type RecoveryCommand, type RecoveryIntent, type RecoveryRequest, type RecoveryRoute } from "../../src/shared/recovery-wire";
import { isRecord } from "../../src/shared/json";
import { makeBed, makeKey, OWNER } from "../app/helpers";
import { FakeClock, settle } from "../standin/clock";
import { ExtensionHost, PROXY_TIMEOUT_MS } from "../standin/host";
import { LumiverseServer } from "../standin/http";
import { ADMIN, installRpe } from "../standin/install";
import { StandIn } from "../standin/lumiverse";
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

describe("the extension's update announcement", () => {
  const hash = "a".repeat(64);
  const refused = { error: "busy", taken: false, user: OWNER, hash, retryAfterMs: 2000 };

  function worker(answer: (request: Request) => Promise<Response>, base = RPE, key = "fixture") {
    const host = new ExtensionHost();
    const clock = new FakeClock();
    host.clock = clock;
    const spindle = host.install(["cors_proxy"]);
    const messages: unknown[] = [];
    const requests: Request[] = [];
    host.frontends = m => { messages.push(m.payload); return true; };
    host.servers.set(base, async request => {
      if (new URL(request.url).pathname === CONFIRM_PATH) {
        if (request.headers.get(USER_HEADER) !== OWNER || request.headers.get("authorization") !== `Bearer ${key}`) return new Response(null, { status: 403 });
        return Response.json({ rpe: "confirmed", user: OWNER, relay: RELAY_SESSION });
      }
      requests.push(request);
      return answer(request);
    });
    const log = () => {};
    const registrations = new Registrations({ storage: spindle.userStorage, connections: spindle.connections, proxy: spindle.cors, unread() {}, log });
    const pipe = startPipe({
      spindle, registrations, missing: () => [], build: "fixture", statedHash: hash, log, registered() {}, refused() {},
      later(run, ms) {
        const handle = clock.setTimeout(run, ms);
        return () => clock.clearTimeout(handle);
      },
    });
    const registration: Registration = { v: 1, base, key, connections: [], relay: RELAY_SESSION, build: "fixture", values: { questionMs: 3000, logChars: 200 } };
    const register = (user = OWNER) => spindle.fromFrontend({ rpe: "register", registration }, user, RELAY_SESSION);
    return { messages, clock, requests, register, spindle, stop: () => { pipe.stop(); spindle.stop(); } };
  }

  test("a withheld first confirmation leaves registration with the relay until RPE can confirm it", async () => {
    const clock = new FakeClock();
    const host = new StandIn();
    const server = new LumiverseServer({ host, clock, accounts: [{ id: OWNER, username: "river", password: "fixture" }] });
    const session = new LumiverseSession({ base: server.base, fetch: server.fetch, signIn: null, save: async () => {}, owner: () => OWNER, clock, log() {} });
    const socket = new LumiverseSocket({ session, open: server.open, clock, log() {}, frontendSession: RELAY_SESSION });
    const { id } = await installRpe(host, { code: api => startExtension(api, { statedHash: hash }) });
    const paths: string[] = [];
    let held = true;
    host.servers.set(RPE, async request => {
      const path = new URL(request.url).pathname;
      paths.push(path);
      if (path === CONFIRM_PATH) return held ? Response.json({ error: "returning" }, { status: 503 }) : Response.json({ rpe: "confirmed", user: OWNER, relay: RELAY_SESSION });
      return Response.json({ taken: true, words: "accepted" });
    });
    const relay = new Relay({
      socket, clock, extension: async () => id, held() {}, permissions() {}, extensionBuild() {}, follow() { throw new Error("unexpected follow"); },
      registration: () => ({ v: 1, base: RPE, key: "fixture", connections: [], relay: RELAY_SESSION, build: "fixture", values: { questionMs: 3000, logChars: 200 } }),
    });
    try {
      await session.signIn("river", "fixture");
      relay.start();
      socket.start();
      await clock.advance(RELAY_DEFAULTS.retryMs - 1);
      expect(paths).toEqual([CONFIRM_PATH]);
      held = false;
      await clock.advance(RELAY_DEFAULTS.retryMs * 2);
      expect(paths).toEqual([CONFIRM_PATH, CONFIRM_PATH, ARRIVED_PATH]);
    } finally {
      relay.stop();
      socket.stop();
      host.spindle.disable(ADMIN, id);
      server.stop();
    }
  });

  test("one digest crosses return, backup and a maintenance hold without a page, despite duplicate registrations", async () => {
    const bed = await makeBed();
    let returning = true;
    const staged: string[] = [];
    const replies: unknown[] = [];
    const path = join(bed.root, "fixture");
    const app = await openApp({
      paths: bed.paths, config: bed.config(), version: "fixture", ui: null, log: lineLog(() => {}),
      areas: [{ name: "service", mount: at => { at.routes.add("service", serviceRoutes(at)); } }],
      appFile: {
        path, returning: () => returning, service: async () => false, restart() {}, sleep: async () => {},
        buildOf: async () => ({ build: "fixture" }), startsOn: async () => null,
        settings: async () => ({ restart: false, versionWaitMs: 10000, lookEveryMs: 2000, startTries: 5, startWindowMs: 60000, checkWaitMs: 10000, keepCopies: 1 }),
        copy: {
          source: path, installed: async () => null, fellBack: async () => null, cameUp: async () => {},
          fetch: async digest => { staged.push(digest); return { build: "next" }; },
          drop: async () => {}, swapIn: async () => {}, tryStart: async () => null,
        },
      },
    });
    let pipe: ReturnType<typeof worker> | undefined;
    try {
      const server = await app.start();
      const w = pipe = worker(async request => {
        const response = await fetch(request);
        replies.push({ status: response.status, body: await response.clone().json() });
        return response;
      }, server.loopback, await makeKey(app, "extension"));
      const tick = app.config.service.heartbeatMs;
      w.register("another");
      await w.clock.advance(0);
      expect(w.messages).toContainEqual(expect.objectContaining({ rpe: "refused" }));
      expect(w.requests).toHaveLength(0);
      w.register();
      await w.clock.advance(0);
      await until("the return refusal", () => replies.length === 1);
      await settle();
      expect(replies).toEqual([{ status: 503, body: expect.objectContaining({ taken: false, hash, user: OWNER, retryAfterMs: tick }) }]);
      for (let i = 0; i < 5; i++) w.register();
      w.register("another");
      await w.clock.advance(tick - 1);
      expect(w.requests).toHaveLength(1);
      const backup = await acquire(bed.paths.root, "backup");
      try {
        returning = false;
        await w.clock.advance(1);
        await until("the backup refusal", () => replies.length === 2);
        await settle();
        expect(replies[1]).toMatchObject({ status: 409, body: { taken: false, hash, user: OWNER, retryAfterMs: tick } });
        expect(staged).toHaveLength(0);
      } finally {
        backup.release();
      }
      app.builds.recoveryActivity((): "idle" => "idle");
      const hold = { id: "fixture", until: Date.now() + app.config.service.lossMs };
      expect(await app.builds.recoveryWork(hold)).toBe("idle");
      await w.clock.advance(tick);
      await until("a maintenance refusal", () => replies.length === 3);
      await settle();
      expect(replies[2]).toMatchObject({ status: 503, body: { taken: false, hash, user: OWNER, retryAfterMs: tick } });
      expect(app.builds.held(hold.id)).toBeTrue();
      expect(staged).toHaveLength(0);
      app.builds.release(hold.id);
      await w.clock.advance(tick);
      await until("the accepted digest", () => replies.length === 4);
      await settle();
      expect(replies[3]).toMatchObject({ status: 200, body: { taken: true } });
      expect(await readFile(join(operationRoot(bed.paths.root), "arrival"), "utf8")).toBe(hash);
      await app.builds.drained();
      w.register();
      await w.clock.advance(tick * 5);
      expect(staged).toEqual([hash]);
      expect(w.requests.map(r => [new URL(r.url).pathname, r.headers.get(USER_HEADER)])).toEqual(Array(4).fill([ARRIVED_PATH, OWNER]));
      expect(w.clock.pending).toBe(0);
    } finally {
      pipe?.stop();
      await app.close();
      await bed.remove();
    }
  });

  test("uncertain and final answers stay final across registration and time", async () => {
    const late = Promise.withResolvers<Response>();
    const timeout = () => late.promise;
    for (const answer of [
      async () => { throw new Error("lost"); },
      timeout,
      async () => new Response("{", { status: 503 }),
      async () => Response.json({ error: "busy" }, { status: 503 }),
      async () => Response.json({ taken: false }, { status: 409 }),
      async () => Response.json({ ...refused, user: "another" }, { status: 409 }),
      async () => Response.json({ ...refused, hash: "b".repeat(64) }, { status: 503 }),
      async () => Response.json({ ...refused, retryAfterMs: 0 }, { status: 409 }),
      async () => Response.json({ ...refused, retryAfterMs: Number.MAX_SAFE_INTEGER }, { status: 503 }),
      async () => Response.json({ ...refused, words: "accepted" }, { status: 503 }),
      async () => Response.json({ ...refused, taken: true }, { status: 503 }),
      async () => Response.json(refused, { status: 500 }),
      async () => Response.json({ taken: true, words: "accepted" }),
    ]) {
      const w = worker(answer);
      try {
        w.register();
        w.register();
        await w.clock.advance(PROXY_TIMEOUT_MS);
        if (answer === timeout) late.resolve(Response.json(refused, { status: 503 }));
        w.register();
        await w.clock.advance(PROXY_TIMEOUT_MS);
        expect(w.requests).toHaveLength(1);
        expect(w.clock.pending).toBe(0);
      } finally {
        w.stop();
      }
    }
  });

  test("a page mutation never follows an arrival receipt", async () => {
    const w = worker(async request => new URL(request.url).pathname === ARRIVED_PATH
      ? Response.json({ taken: true, words: "accepted" })
      : Response.json(refused, { status: 503 }));
    try {
      w.register();
      await w.clock.advance(0);
      w.spindle.fromFrontend({ rpe: "request", id: "press", method: "POST", path: "/api/v1/update", headers: {}, body: "{}" }, OWNER, PAGE);
      await w.clock.advance(PROXY_TIMEOUT_MS);
      expect(w.requests.map(r => new URL(r.url).pathname)).toEqual([ARRIVED_PATH, "/api/v1/update"]);
      expect(w.messages).toContainEqual(expect.objectContaining({ rpe: "response", id: "press", status: 503 }));
    } finally {
      w.stop();
    }
  });

  test("unload cancels a waiting digest and discards a late refusal", async () => {
    for (const waiting of [true, false]) {
      const response = Promise.withResolvers<Response>();
      const w = worker(() => response.promise);
      w.register();
      await w.clock.advance(0);
      expect(w.requests).toHaveLength(1);
      const refuse = () => response.resolve(Response.json(refused, { status: 409 }));
      if (waiting) {
        refuse();
        await settle();
        expect(w.clock.pending).toBe(1);
      }
      w.stop();
      if (!waiting) refuse();
      await settle();
      expect(w.clock.pending).toBe(0);
      await w.clock.advance(PROXY_TIMEOUT_MS);
      expect(w.requests).toHaveLength(1);
    }
  });
});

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

  test("a disconnected Chord forward returns 503 to its requesting page", async () => {
    const rig = await new Rig().start();
    const answer = Promise.withResolvers<unknown>();
    rig.lv.servers.set(RPE, async () => { throw Error("Disconnected"); });
    rig.lv.frontends = m => {
      if (m.session === PAGE && isRecord(m.payload) && m.payload.id === "chord") answer.resolve(m.payload);
      return true;
    };
    rig.ext.fromFrontend({ rpe: "request", id: "chord", method: "POST", path: "/api/v1/rph/chord",
      headers: { authorization: "Bearer rpp_page" }, body: JSON.stringify({ op: "open", linkId: "sample" }) }, USER, PAGE);
    expect(await answer.promise).toMatchObject({ rpe: "response", status: 503 });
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
  async function monitor(beforeRecord?: () => Promise<void>) {
    const signing = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    const route: RecoveryRoute = {
      base: "https://example.test", user: USER, installation: "installed", scope: "operator",
      publicKey: hex(await crypto.subtle.exportKey("raw", signing.publicKey)), worker: recoveryId(), monitor: recoveryId(), epoch: recoveryId(),
    };
    const state: RecoveryObservation = { revision: "one", boot: "first", checkedAt: 100, service: "running", work: "idle", readiness: "ready", heartbeat: "advancing", maintenance: "none", action: "restart" };
    const service = { count: 0, active: "active" as "inactive" | "active" | "unavailable", allowed: true, connected: true, now: 100 };
    const recorded = new Map<string, "recovered" | "unknown">();
    const port: RecoveryService = {
      async allowed() { return service.allowed; },
      async activeSession(user) { expect(user).toBe(USER); return service.active; },
      async observe() { return { ...state, checkedAt: service.now }; },
      async outcome(id) { return recorded.get(id) ?? null; },
      async perform({ admit, id }) {
        if (!await admit({ ...state, checkedAt: service.now })) return "refused";
        expect(await admit(state)).toBe(false);
        await beforeRecord?.();
        recorded.set(id, "recovered");
        service.count++;
        return "recovered";
      },
    };
    const register = (binding: RecoveryRoute) => new RecoveryProtocol(binding, port, {
      authority: async () => service.allowed ? null : "permission", connected: async () => service.connected, now: () => service.now,
    });
    return { protocol: register(route), register, service, route, state, signing, recorded };
  }

  test("the worker uses the sender, ignores client routing and keeps the installed key through a false registration", async () => {
    const { route, signing } = await monitor();
    const rig = await new Rig().start();
    let closed!: (payload: unknown, user?: string) => void;
    let lookup: Promise<string[]> | undefined;
    const worker = startRecoveryWorker({
      ...rig.ext,
      permissions: { ...rig.ext.permissions, getGranted: () => lookup ?? rig.ext.permissions.getGranted() },
      on(event, handler) {
        expect(event).toBe("FRONTEND_SESSION_CLOSED");
        closed = handler;
        return () => {};
      },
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
      const started = performance.now();
      send(route.monitor, { kind: "hello", binding: route, epoch: route.epoch });
      const challenge = await next();
      send(route.monitor, { kind: "hello", binding: route, epoch: route.epoch });
      expect((await next()).payload.route).toEqual(challenge.payload.route);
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
      expect(performance.now() - started).toBeLessThan(1000);
      send(PAGE, { kind: "call", request, user: USER, route: registered }, "other");
      expect(await next()).toMatchObject({ user: "other", session: PAGE, payload: { kind: "fault" } });
      send(PAGE, { kind: "call", request, user: "other", document: route.monitor });
      expect(await next()).toMatchObject({ session: route.monitor, user: USER, payload: { kind: "request", document: PAGE, route: registered } });

      const id = recoveryId();
      const command = { op: "confirm", id, challenge: recoveryId(), proof: "b".repeat(128) };
      send(PAGE, { kind: "call", request: { ...request, command } });
      expect((await next()).payload.kind).toBe("request");
      const check = { kind: "check", route: registered, document: PAGE, nonce: recoveryId(), id } as const;
      const probe = { kind: "signed", body: check, signature: await signRecovery(signing.privateKey, check) };
      const grants = Promise.withResolvers<string[]>();
      lookup = grants.promise;
      send(route.monitor, probe);
      closed({ frontendSessionId: PAGE }, USER);
      expect((await next()).payload.kind).toBe("gone");
      grants.resolve(await rig.ext.permissions.getGranted());
      send(route.monitor, probe);
      // A second document still gets a positive response after the first closes.
      const second = recoveryId();
      send(second, { kind: "call", request: { ...request, command } });
      expect((await next()).payload.kind).toBe("request");
      const other = { ...check, document: second, nonce: recoveryId() };
      send(route.monitor, { kind: "signed", body: other, signature: await signRecovery(signing.privateKey, other) });
      expect((await next()).payload).toMatchObject({ kind: "checked", nonce: other.nonce });

      lookup = Promise.resolve([]);
      send(second, { kind: "call", request });
      expect((await next()).payload.kind).toBe("renew");
      expect((await next()).payload.reason).toBe("permission");
      lookup = undefined;
      worker.reset(true);
      expect((await next()).payload.kind).toBe("wake");
      send(second, { kind: "call", request });
      expect((await next()).payload.kind).toBe("fault");
      send(route.monitor, { kind: "hello", binding: route, epoch: recoveryId() });
      const replacement = (await next()).payload.route;
      if (!recoveryRoute(replacement)) throw new Error();
      expect(replacement.worker).not.toBe(registered.worker);
      const register = { kind: "register", route: replacement } as const;
      send(route.monitor, { kind: "signed", body: register, signature: await signRecovery(signing.privateKey, register) });
      expect((await next()).payload.kind).toBe("ready");
    } finally {
      worker.stop();
      rig.running.stop();
    }
  });

  test("a worker loaded without pins cannot select a first sender or substitute a different signed address", async () => {
    const rig = await new Rig().start();
    const expected = await monitor();
    const other = await monitor();
    const stated = "3".repeat(64);
    const worker = startRecoveryWorker({
      ...rig.ext,
      host: { extensionInstallationId: expected.route.installation, capabilities: { "frontend-session-routing-v1": 1 } },
      manifest: { identifier: "lumi_rp_engine" },
    }, stated);
    const replies: { session?: string; payload: Record<string, unknown> }[] = [];
    rig.lv.frontends = message => {
      if (isRecord(message.payload) && message.payload.recovery === RECOVERY) {
        replies.push({ session: message.session, payload: message.payload });
      }
      return true;
    };
    const send = (doc: string, body: object, user = USER) => rig.ext.fromFrontend({ recovery: RECOVERY, ...body }, user, doc);
    const next = () => until("an addressed response", () => replies.shift());
    async function register({ route, signing }: typeof expected) {
      send(route.monitor, { kind: "hello", binding: route, epoch: recoveryId() });
      const challenge = await next();
      expect(challenge.payload.stated).toBe(stated);
      if (!recoveryRoute(challenge.payload.route)) throw new Error();
      const body = { kind: "register", route: challenge.payload.route } as const;
      send(route.monitor, { kind: "signed", body, signature: await signRecovery(signing.privateKey, body) });
      expect((await next()).payload.kind).toBe("ready");
    }
    try {
      const pin = await recoveryPin(expected.route);
      const address = await recoveryAddress(pin.subject, pin.scope, pin.publicKey);
      const call = { kind: "call", request: { rid: recoveryId(), key: "b".repeat(64), command: { op: "status" } } };
      await register(other);
      send(PAGE, call);
      expect((await next()).payload.kind).toBe("fault");
      send(PAGE, { ...call, address });
      expect((await next()).payload.kind).toBe("fault");
      await register(expected);
      await register(other);
      send(PAGE, { ...call, address }, "other");
      expect((await next()).payload.kind).toBe("fault");
      send(PAGE, { ...call, address });
      expect(await next()).toMatchObject({ session: expected.route.monitor, payload: { kind: "request" } });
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

  test("a replacement worker cannot infer absence during durable admission on its predecessor", async () => {
    const admitted = Promise.withResolvers<void>();
    const record = Promise.withResolvers<void>();
    const { protocol, register, service, route, state } = await monitor(() => {
      admitted.resolve();
      return record.promise;
    });
    const pair = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    const key = hex(await crypto.subtle.exportKey("raw", pair.publicKey));
    const id = recoveryId();
    const prepared = await protocol.handle(PAGE, { rid: recoveryId(), key, command: {
      op: "prepare", id, action: "restart", revision: state.revision, boot: state.boot, worker: route.worker,
    } });
    if (prepared.kind !== "prepared") throw new Error();
    const { challenge } = prepared;
    const performing = protocol.handle(PAGE, { rid: recoveryId(), key, command: {
      op: "confirm", id, challenge: challenge.nonce, proof: await signRecovery(pair.privateKey, challenge),
    } });
    await admitted.promise;
    protocol.drop();
    service.now = challenge.expires;
    const next = register({ ...route, worker: recoveryId() });
    const lookup = () => next.handle(PAGE, { rid: recoveryId(), key, command: { op: "outcome", id } });
    expect(await lookup()).toEqual({ kind: "outcome", outcome: "pending" });
    record.resolve();
    await performing;
    expect(await lookup()).toEqual({ kind: "outcome", outcome: "recovered" });
    expect(service.count).toBe(1);
  });

  test("without RPE HTTP, preflight checks each press, no sign-in data crosses the pipe, lost replies rejoin by id only", async () => {
    const { protocol, service, route, signing, recorded } = await monitor();
    const pin = await recoveryPin(route);
    const manifest = { identifier: "lumi_rp_engine", rpeRecovery: [pin] };
    let session: string | null = "signed-in";
    let user = USER;
    const storage = new Map<string, string>();
    const receipts = () => [...storage].filter(([name]) => name.startsWith("rpe:recovery:"));
    const held = () => JSON.parse(receipts()[0]?.[1] ?? "null");
    let sent = 0;
    let reads = 0;
    let lose = false;
    let beforeDelivery = false;
    let duplicate = false;
    let previous: unknown;
    let controller = new AbortController();
    let ready = false;
    function mount(document: string) {
      let receive: ((message: unknown) => void) | undefined;
      const link = recoveryPage({
        host: { extensionInstallationId: route.installation }, get frontendSessionId() { return ready ? document : undefined; },
        onBackendMessage(handler) { receive = handler; return () => { receive = undefined; }; },
        sendToBackend(payload) {
          expect(JSON.stringify(payload)).not.toContain("signed-in");
          expect(JSON.stringify(payload)).not.toContain("browser-private");
          sent++;
          const { request } = payload as { request: RecoveryRequest };
          if (beforeDelivery) { controller.abort(); return; }
          void protocol.handle(document, request).then(async (result) => {
            if (duplicate) {
              const early: RecoveryAnswer = { kind: "answer", request, result: { kind: "error", reason: "busy" }, route, document };
              receive?.({ recovery: RECOVERY, kind: "signed", body: early, signature: await signRecovery(signing.privateKey, early) });
              return;
            }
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
        storage: () => ({ getItem: (slot) => storage.get(slot) ?? null, setItem: (slot, id) => { storage.set(slot, id); }, removeItem: (slot) => { storage.delete(slot); } }),
        async fetch(path, init) {
          expect(init).toMatchObject({ method: "GET", credentials: "same-origin", redirect: "error", cache: "no-store" });
          if (path === "/api/v1/spindle/installed/manifest") return Response.json(manifest);
          expect(path).toBe("/api/auth/get-session");
          reads++;
          return Response.json(session ? { user: { id: user }, session: { id: session, token: "browser-private" } } : null);
        },
      });
      return Object.assign((intent: RecoveryIntent) => link.ask(intent, 3000, controller.signal), link);
    }
    const ask = mount(PAGE);
    expect(await ask("status")).toEqual({ kind: "error", reason: "routing" });
    ready = true;
    // Leave room for a simulated expiry while both observations are near the browser clock.
    service.now = Date.now() - 10_000;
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
    expect(held()).toEqual({ id: offer.challenge.id, expires: offer.challenge.expires, worker: route.worker });
    expect(JSON.stringify([...storage])).not.toContain("signed-in");
    controller = new AbortController();
    lose = false;
    manifest.rpeRecovery = [];
    const withoutPin = mount(recoveryId());
    expect(await withoutPin("status")).toMatchObject({ reason: "unpaired" });
    expect(await withoutPin.ordinary(3000)).toBeFalse();
    expect(held().id).toBe(offer.challenge.id);
    manifest.rpeRecovery = [pin];
    const reloaded = mount(recoveryId());
    expect(await reloaded("outcome")).toEqual({ kind: "outcome", outcome: "recovered" });
    expect(receipts().length).toBe(0);
    expect((await reloaded("confirm")).kind).toBe("error");
    expect(service.count).toBe(1);

    // Lost before delivery. A different account and a replacement key cannot read or settle this slot.
    service.now += 1000;
    await reloaded("status");
    const missed = await reloaded("prepare");
    if (missed.kind !== "prepared") throw new Error();
    beforeDelivery = true;
    expect((await reloaded("confirm")).kind).toBe("error");
    controller = new AbortController();
    beforeDelivery = false;
    const next = mount(recoveryId());
    const prior = sent;
    user = "other";
    expect(await next("status")).toMatchObject({ reason: "unenrolled" });
    expect(await next.ordinary(3000)).toBe(true);
    manifest.rpeRecovery.push(await recoveryPin({ ...route, user }));
    expect(await next.ordinary(3000)).toBe(false);
    expect(await next("outcome")).toMatchObject({ reason: "stale" });
    user = USER;
    manifest.rpeRecovery = [{ ...pin, publicKey: "a".repeat(64) }];
    expect(await next("outcome")).toMatchObject({ reason: "stale" });
    expect(sent).toBe(prior);
    expect(held().id).toBe(missed.challenge.id);
    manifest.rpeRecovery = [pin];
    expect((await next("status")).kind).toBe("status");
    expect(next.pending()).toBe(true);
    expect(await next("prepare")).toMatchObject({ reason: "stale" });
    expect(await next("outcome")).toMatchObject({ outcome: "pending" });
    service.now = missed.challenge.expires;
    expect(await next("outcome")).toEqual({ kind: "absent", checkedAt: service.now });
    expect(next.pending()).toBe(false);
    expect(service.count).toBe(1);

    // An early signed busy reply must never discard an operation. A journaled unknown survives expiry.
    await next("status");
    const last = await next("prepare");
    if (last.kind !== "prepared") throw new Error();
    duplicate = true;
    expect(await next("confirm")).toMatchObject({ reason: "busy" });
    duplicate = false;
    expect(next.pending()).toBe(true);
    recorded.set(last.challenge.id, "unknown");
    service.now = last.challenge.expires;
    expect(await next("outcome")).toMatchObject({ outcome: "unknown" });
    expect(next.pending()).toBe(true);
    expect((await next("status")).kind).toBe("status");
    expect(await next("prepare")).toMatchObject({ reason: "stale" });
    recorded.set(last.challenge.id, "recovered");
    expect(await next("outcome")).toMatchObject({ outcome: "recovered" });
    expect(service.count).toBe(2);
    expect(receipts().length).toBe(0);
  });
});
