import { RecoveryProtocol } from "../../app/recovery/protocol";
import type { RecoveryTransportOptions } from "../../app/recovery/transport-port";
import { grants, recoveryInstallation } from "./recovery-install";
import { isRecord, safeKey } from "../../shared/json";
import { pinned, type RecoveryBinding } from "../../shared/recovery";
import { RECOVERY, isId, isKey, readRecoveryRequest, recoveryId, recoveryRoute, same, signRecovery, type MonitorBody, type RecoveryFault, type RecoveryRoute } from "../../shared/recovery-wire";
import { EXTENSION_IDENTIFIER } from "./pipe-wire";
import { LumiverseError, LumiverseSession, type Fetch, type StoredSignIn } from "./session";
import { bunSocket, LumiverseSocket, newFrontendSession, SOCKET_DEFAULTS, type LumiverseSocketDeps, type OpenSocket } from "./socket";

const clock = {
  now: Date.now,
  setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
  clearTimeout: (timer: unknown) => clearTimeout(timer as Timer),
};

interface RecoveryIO {
  fetch: Fetch;
  open: OpenSocket;
  sessionClock: LumiverseSocketDeps["clock"];
}

function recoveryConnection(io: RecoveryIO, binding: RecoveryBinding, signIn: StoredSignIn, allowed: () => Promise<boolean>, timing: RecoveryTransportOptions["timing"]) {
  const { base, user, installation, publicKey, scope } = binding;
  const url = new URL(base);
  if (url.origin !== base || (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))) ||
    !safeKey(user) || !safeKey(installation) || !/^[\w-]+$/.test(installation) || !isKey(publicKey) || (scope !== "operator" && scope !== "user") ||
    signIn.user !== user || !signIn.token) throw new Error("Invalid recovery enrollment");
  const settings = timing?.socket ?? SOCKET_DEFAULTS;
  const monitor = newFrontendSession();
  const shutdown = new AbortController();
  const session = new LumiverseSession({
    base, signIn: { ...signIn }, clock: io.sessionClock, keepEveryMs: timing && (() => timing.sessionCheckMs), owner: () => user, save: async () => {}, log: () => {},
    async fetch(url, init) {
      if (url.endsWith("/api/v1/ws-ticket") && !(await allowed())) throw new Error();
      return io.fetch(url, { ...init, signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(settings.openMs)]) });
    },
  });
  const socket = new LumiverseSocket({ clock, session, open: io.open, settings: () => settings, frontendSession: monitor, log: () => {} });
  session.keep();
  const off = session.onChange(state => {
    if (state.state !== "signed-in") {
      socket.stop();
      session.stop();
    }
  });
  async function verify(refresh?: (manifest: unknown) => Promise<void>): Promise<RecoveryFault | null> {
    try {
      const result = await recoveryInstallation(session, user, installation);
      if (result.reason) return result.reason;
      if (result.binding.scope !== scope) return "unpaired";
      const read = () => session.json("GET", "/api/v1/spindle/" + installation + "/manifest");
      let manifest = await read();
      if (!isRecord(manifest) || manifest.identifier !== EXTENSION_IDENTIFIER || !grants(manifest.permissions)) return "permission";
      if (refresh) {
        await refresh(manifest);
        manifest = await read();
      }
      if (!isRecord(manifest) || manifest.identifier !== EXTENSION_IDENTIFIER || !grants(manifest.permissions) ||
        !(await pinned(manifest, binding))) return "unpaired";
      return null;
    } catch (e) {
      return e instanceof LumiverseError && (e.status === 401 || e.status === 403 || e.problem === "signed-out") ? "authentication" : "unavailable";
    }
  }
  return { monitor, socket, verify, stop() { shutdown.abort(); off(); socket.stop(); session.stop(); } };
}

export type { RecoveryTransportOptions, RecoveryAdmission, RecoveryService } from "../../app/recovery/transport-port";

/** Outbound only. No seat, ordinary relay, page token, RPE listener or secrets writer. */
export function startRecoveryTransport({ binding, signIn, privateKey, service, linked, refresh, registered, timing, requestsPerSecond }: RecoveryTransportOptions,
  io: RecoveryIO = { fetch, open: bunSocket, sessionClock: clock }) {
  if (privateKey.extractable || privateKey.type !== "private" || privateKey.algorithm.name !== "Ed25519" || !privateKey.usages.includes("sign")) throw new Error("Invalid recovery signing key");
  const { base, scope, publicKey, user, installation } = binding;
  const connection = recoveryConnection(io, { base, scope, publicKey, user, installation }, signIn, linked ?? (() => service.allowed()), timing);
  const settings = timing?.socket ?? SOCKET_DEFAULTS;
  const { socket, monitor } = connection;
  let epoch = "";
  let verifying = "";
  let route: RecoveryRoute | null = null;
  let protocol: RecoveryProtocol | null = null;
  let retry: Timer | undefined;
  let check: { document: string; nonce: string; finish(value: boolean): void } | undefined;

  const send = (payload: object) => socket.send({ type: "SPINDLE_BACKEND_MSG", extensionId: installation, payload: { recovery: RECOVERY, ...payload } });
  const authority = async (): Promise<RecoveryFault | null> => (await service.allowed()) ? connection.verify() : "unpaired";
  async function signed(body: MonitorBody) {
    const signature = await signRecovery(privateKey, body);
    if (body.route === route) send({ kind: "signed", body, signature });
  }

  // The worker rechecks the current grants and live registration under the local lock. A missing reply never admits.
  function connected(document: string, id: string) {
    return new Promise<boolean>((resolve) => {
      if (!route || !protocol || check) return resolve(false);
      const nonce = recoveryId();
      const timer = setTimeout(() => finish(false), settings.pongMs);
      function finish(value: boolean) {
        clearTimeout(timer);
        if (check?.nonce === nonce) check = undefined;
        resolve(value);
      }
      check = { document, nonce, finish };
      void signed({ kind: "check", route, document, nonce, id }).catch(() => finish(false));
    });
  }

  function drop() {
    registered?.(false);
    clearTimeout(retry);
    check?.finish(false);
    protocol?.drop();
    protocol = null;
    route = null;
    epoch = "";
    verifying = "";
  }
  function register(fast = true) {
    drop();
    if (!socket.open) return;
    epoch = recoveryId();
    // A reload can deliver the first hello before the new worker listens.
    // Retry once promptly, keeping the epoch during signature verification.
    const hello = () => send({ kind: "hello", binding: { base, scope, publicKey }, epoch });
    retry = setTimeout(() => {
      retry = setTimeout(() => register(false), settings.retryMaxMs);
      if (!route && !verifying) hello();
    }, fast ? Math.min(180, settings.retryMaxMs) : settings.retryMaxMs);
    hello();
  }

  async function receive(event: string, payload: unknown) {
    if (!socket.open || !isRecord(payload) || payload.extensionId !== installation || payload.identifier !== EXTENSION_IDENTIFIER) return;
    if (event === "SPINDLE_EXTENSION_LOADED") return register();
    if (event === "SPINDLE_EXTENSION_UNLOADED") return drop();
    const msg = payload.data;
    if (event !== "SPINDLE_FRONTEND_MSG" || !isRecord(msg) || msg.recovery !== RECOVERY || !recoveryRoute(msg.route)) return;
    const r = msg.route;
    if (r.user !== user || r.monitor !== monitor || r.installation !== installation || r.scope !== scope || r.base !== base || r.publicKey !== publicKey) return;
    if (msg.kind === "wake" && !protocol) return register();
    if (r.epoch !== epoch) return;
    if (msg.kind === "challenge" && !route) {
      verifying = epoch;
      const current = () => socket.open && r.epoch === epoch && !route;
      const hash = msg.stated;
      const instance = msg.instance;
      if (refresh && linked) {
        if (!isKey(hash) || !isId(instance) || !await linked() || !current()) return;
        if (await connection.verify(live => refresh(hash, live, current, instance))) return;
      }
      if (await authority() || !current()) return;
      route = r;
      return signed({ kind: "register", route });
    }
    if (!route || !same(route, r)) return;
    if (msg.kind === "renew") return register();
    if (msg.kind === "ready" && !protocol) {
      clearTimeout(retry);
      protocol = new RecoveryProtocol(route, service, { authority, connected, now: Date.now, requestsPerSecond });
      registered?.(true);
      return;
    }
    if (!protocol) return;
    if (msg.kind === "checked" && check && msg.nonce === check.nonce) {
      check.finish(true);
      return;
    }
    const document = msg.document;
    if (!isId(document) || document === monitor) return;
    if (msg.kind === "gone") {
      protocol.drop(document);
      if (check?.document === document) check.finish(false);
      return;
    }
    if (msg.kind !== "request") return;
    const request = readRecoveryRequest(msg.request);
    if (!request) return;
    const current = route;
    const result = await protocol.handle(document, request);
    if (current === route) await signed({ kind: "answer", route, document, request, result });
  }

  const offState = socket.onState((state) => { if (state.state !== "open") drop(); });
  const offOpen = socket.onOpen(() => register());
  const offEvent = socket.onEvent((event, payload) => {
    const heard = epoch;
    void receive(event, payload).catch(() => {
      if (epoch !== heard) return;
      drop();
      if (socket.open) retry = setTimeout(register, settings.retryMaxMs);
    });
  });
  socket.start();
  return { stop() { drop(); offState(); offOpen(); offEvent(); connection.stop(); } };
}
