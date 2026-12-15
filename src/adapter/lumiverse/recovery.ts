import { RecoveryProtocol } from "../../app/recovery/protocol";
import type { RecoveryTransportOptions } from "../../app/recovery/transport-port";
import { missing } from "../../ext/permissions";
import { isRecord, safeKey } from "../../shared/json";
import { pinned, type RecoveryBinding } from "../../shared/recovery";
import { RECOVERY, isId, isKey, readRecoveryRequest, recoveryId, recoveryRoute, same, signRecovery, type MonitorBody, type RecoveryFault, type RecoveryRoute } from "../../shared/recovery-wire";
import { EXTENSION_IDENTIFIER } from "./pipe-wire";
import { LumiverseError, LumiverseSession, type StoredSignIn } from "./session";
import { bunSocket, LumiverseSocket, newFrontendSession, SOCKET_DEFAULTS } from "./socket";

const clock = {
  now: Date.now,
  setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
  clearTimeout: (timer: unknown) => clearTimeout(timer as Timer),
};

function recoveryConnection(binding: RecoveryBinding, signIn: StoredSignIn, allowed: () => Promise<boolean>) {
  const { base, user, installation, publicKey, scope } = binding;
  const url = new URL(base);
  if (url.origin !== base || (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))) ||
    !safeKey(user) || !safeKey(installation) || !/^[\w-]+$/.test(installation) || !isKey(publicKey) || (scope !== "operator" && scope !== "user") ||
    signIn.user !== user || !signIn.token) throw new Error("Invalid recovery enrollment");
  const monitor = newFrontendSession();
  const shutdown = new AbortController();
  const session = new LumiverseSession({
    base, signIn: { ...signIn }, clock, owner: () => user, save: async () => {}, log: () => {},
    async fetch(url, init) {
      if (url.endsWith("/api/v1/ws-ticket") && !(await allowed())) throw new Error();
      return fetch(url, { ...init, signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(SOCKET_DEFAULTS.openMs)]) });
    },
  });
  const socket = new LumiverseSocket({ clock, session, open: bunSocket, frontendSession: monitor, log: () => {} });
  async function verify(): Promise<RecoveryFault | null> {
    try {
      const login = await session.json("GET", "/api/auth/get-session");
      if (!isRecord(login) || !isRecord(login.user) || login.user.id !== user) return "authentication";
      const list = await session.json("GET", "/api/v1/spindle");
      if (!isRecord(list) || !Array.isArray(list.extensions)) return "unavailable";
      const found = list.extensions.filter((e) => isRecord(e) && (e.id === installation || e.identifier === EXTENSION_IDENTIFIER));
      const info = found[0];
      if (found.length !== 1 || info.id !== installation || info.identifier !== EXTENSION_IDENTIFIER || info.enabled !== true ||
        info.status !== "running" || info.metadata?.install_scope !== scope || (scope === "user" && info.metadata.installed_by_user_id !== user)) return "unpaired";
      const manifest = await session.json("GET", "/api/v1/spindle/" + installation + "/manifest");
      if (!isRecord(manifest) || manifest.identifier !== EXTENSION_IDENTIFIER || !(await pinned(manifest, binding))) return "unpaired";
      if (!Array.isArray(info.granted_permissions) || !Array.isArray(manifest.permissions) ||
        missing(info.granted_permissions).length || missing(manifest.permissions as string[]).length) return "permission";
      return null;
    } catch (e) {
      return e instanceof LumiverseError && (e.status === 401 || e.status === 403 || e.problem === "signed-out") ? "authentication" : "unavailable";
    }
  }
  return { monitor, socket, verify, stop() { shutdown.abort(); socket.stop(); session.stop(); } };
}

export type { RecoveryTransportOptions, RecoveryAdmission, RecoveryService } from "../../app/recovery/transport-port";

/** Outbound only. No seat, ordinary relay, page token, RPE listener or secrets writer. */
export function startRecoveryTransport({ binding, signIn, privateKey, service }: RecoveryTransportOptions) {
  if (privateKey.extractable || privateKey.type !== "private" || privateKey.algorithm.name !== "Ed25519" || !privateKey.usages.includes("sign")) throw new Error("Invalid recovery signing key");
  const { base, scope, publicKey, user, installation } = binding;
  const connection = recoveryConnection({ base, scope, publicKey, user, installation }, signIn, () => service.allowed());
  const { socket, monitor } = connection;
  let epoch = "";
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
      const timer = setTimeout(() => finish(false), SOCKET_DEFAULTS.pongMs);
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
    clearTimeout(retry);
    check?.finish(false);
    protocol?.drop();
    protocol = null;
    route = null;
    epoch = "";
  }
  function register() {
    drop();
    if (!socket.open) return;
    epoch = recoveryId();
    retry = setTimeout(register, SOCKET_DEFAULTS.retryMaxMs);
    send({ kind: "hello", binding: { base, scope, publicKey }, epoch });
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
      if (await authority() || r.epoch !== epoch || route) return;
      route = r;
      return signed({ kind: "register", route });
    }
    if (!route || !same(route, r)) return;
    if (msg.kind === "renew") return register();
    if (msg.kind === "ready" && !protocol) {
      clearTimeout(retry);
      protocol = new RecoveryProtocol(route, service, { authority, connected, now: Date.now });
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
  const offOpen = socket.onOpen(register);
  const offEvent = socket.onEvent((event, payload) => {
    const heard = epoch;
    void receive(event, payload).catch(() => {
      if (epoch !== heard) return;
      drop();
      if (socket.open) retry = setTimeout(register, SOCKET_DEFAULTS.retryMaxMs);
    });
  });
  socket.start();
  return { stop() { drop(); offState(); offOpen(); offEvent(); connection.stop(); } };
}
