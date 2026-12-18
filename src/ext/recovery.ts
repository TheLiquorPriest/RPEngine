import { EXTENSION_IDENTIFIER } from "../adapter/lumiverse/pipe-wire";
import { RECOVERY, isId, isKey, readRecoveryRequest, recoveryId, recoveryRoute, same, verifyRecovery, type RecoveryFault, type RecoveryRoute, type WorkerMessage } from "../shared/recovery-wire";
import { isRecord, safeKey } from "../shared/json";
import { pinned, recoveryAddress, recoveryPin } from "../shared/recovery";
import { missing } from "./permissions";
import type { ExtSpindle } from "./spindle";

export function startRecoveryWorker(spindle: ExtSpindle, stated = process.env.RPE_STATED_HASH) {
  // This worker may have loaded before the monitor restored the public pin.
  // It provides addressed delivery, never an account-wide first-sender slot.
  // Both endpoints authenticate the *live* manifest. Legacy calls can address
  // only the verified pin from the immutable startup manifest.
  const instance = recoveryId();
  const legacy = new Map<string, string>();
  const documents = new Map<string, Set<string>>();
  const slot = (user: string, address: string) => JSON.stringify([user, address]);
  const live = new Map<string, RecoveryRoute>();
  const pending = new Map<string, RecoveryRoute>();
  const dormant = new Map<string, RecoveryRoute>();
  const confirming = new Map<string, { document: string; id: string }>();
  const installation = spindle.host?.extensionInstallationId;
  const routing = () => spindle.host?.capabilities["frontend-session-routing-v1"] === 1 && spindle.manifest?.identifier === EXTENSION_IDENTIFIER && safeKey(installation);
  // A close may arrive while the worker is awaiting a grant lookup.
  type Sender = { user: string; document: string; checking?: string };
  const receiving = new Set<Sender>();
  let stopped = false;
  function send(user: string, document: string, data: object) {
    if (!stopped && routing() && isId(document)) spindle.sendToFrontend({ recovery: RECOVERY, ...data }, user, { frontendSessionId: document });
  }
  function toMonitor(message: WorkerMessage) {
    const { user, monitor } = message.route;
    send(user, monitor, message);
  }

  async function receive(p: Record<string, unknown>, sender: Sender) {
    const { user, document } = sender;
    const origin = slot(user, document);
    const fault = (reason: RecoveryFault) => {
      if (isRecord(p.request) && isId(p.request.rid)) send(user, document, { kind: "fault", document, rid: p.request.rid, reason });
    };
    if (!routing() || !installation) return;
    // Track the subject before either asynchronous step. The signature still
    // has to verify before this message can acknowledge anything.
    if (p.kind === "signed" && isRecord(p.body) && p.body.kind === "check" && isId(p.body.document)) sender.checking = p.body.document;
    const grants = await spindle.permissions.getGranted();
    if (!receiving.has(sender)) return;
    if (missing(grants).length) {
      // A host-side revoke may precede the permissions event. Never revive this epoch on a later grant.
      reset(false);
      return fault("permission");
    }
    if (p.kind === "hello" && isRecord(p.binding)) {
      // Select the account, installation and address exclusively from the host.
      const { base, scope, publicKey } = p.binding;
      const route = { base, scope, publicKey, user, installation, monitor: document, epoch: p.epoch, worker: recoveryId() };
      if (!recoveryRoute(route) || (!isKey(stated) && !(await pinned(spindle.manifest, route))) || !receiving.has(sender)) return;
      // Duplicated hellos must not invalidate a challenge already in flight.
      const prior = pending.get(origin);
      if (prior?.epoch === route.epoch && same({ ...route, worker: prior.worker }, prior)) {
        toMonitor({ kind: "challenge", route: prior, stated, instance });
        return;
      }
      pending.set(origin, route);
      toMonitor({ kind: "challenge", route, stated, instance });
      return;
    }
    if (p.kind === "signed" && isRecord(p.body)) {
      const body = p.body;
      const registration = body.kind === "register";
      if (!recoveryRoute(body.route) || body.route.user !== user || body.route.monitor !== document) return;
      const pin = await recoveryPin(body.route);
      const key = slot(user, await recoveryAddress(pin.subject, pin.scope, pin.publicKey));
      const routes = registration ? pending : live;
      const index = registration ? origin : key;
      const route = routes.get(index);
      if (!route || !same(route, body.route) || !(await verifyRecovery(route.publicKey, body, p.signature))) return;
      const fixed = registration && await pinned(spindle.manifest, route);
      if (routes.get(index) !== route || !receiving.has(sender)) return;
      if (registration) {
        pending.delete(origin);
        for (const [other, prior] of live) {
          if (prior.user === user && prior.monitor === document) forget(other);
        }
        dormant.delete(key);
        confirming.delete(key);
        documents.set(key, new Set());
        if (fixed) legacy.set(user, key);
        live.set(key, route);
        toMonitor({ kind: "ready", route });
      } else if (isId(body.document) && documents.get(key)?.has(body.document) && body.document !== document) {
        if (body.kind === "answer") send(user, body.document, { kind: "signed", body, signature: p.signature });
        const from = confirming.get(key);
        if (body.kind === "check" && isId(body.nonce) && from?.document === body.document && from.id === body.id) {
          confirming.delete(key);
          toMonitor({ kind: "checked", route, nonce: body.nonce });
        }
      }
      return;
    }
    if (p.kind !== "call") return;
    const request = readRecoveryRequest(p.request);
    if (!request) return;
    const key = p.address === undefined ? legacy.get(user) : isKey(p.address) ? slot(user, p.address) : undefined;
    const route = key && live.get(key);
    if (!key || !route) return fault(Array.isArray(spindle.manifest?.rpeRecovery) ? "monitor" : "unpaired");
    if (document === route.monitor) return;
    documents.get(key)?.add(document);
    if (request.command.op === "confirm") confirming.set(key, { document, id: request.command.id });
    toMonitor({ kind: "request", route, document, request });
  }

  function forget(key: string) {
    const route = live.get(key);
    if (route && legacy.get(route.user) === key) legacy.delete(route.user);
    live.delete(key);
    documents.delete(key);
    confirming.delete(key);
  }

  const off = spindle.onFrontendMessage((p, user, document) => {
    if (!isRecord(p) || p.recovery !== RECOVERY || !safeKey(user) || !isId(document)) return;
    const sender = { user, document };
    receiving.add(sender);
    void receive(p, sender).catch(() => undefined).finally(() => receiving.delete(sender));
  });
  const closed = spindle.on("FRONTEND_SESSION_CLOSED", (p, user) => {
    if (!user || !isRecord(p) || !isId(p.frontendSessionId)) return;
    const document = p.frontendSessionId;
    for (const sender of receiving) if (sender.user === user && (sender.document === document || sender.checking === document)) receiving.delete(sender);
    pending.delete(slot(user, document));
    for (const [key, route] of dormant) if (route.user === user && route.monitor === document) dormant.delete(key);
    for (const [key, route] of live) {
      if (route.user !== user) continue;
      if (confirming.get(key)?.document === document) confirming.delete(key);
      if (route.monitor === document) forget(key);
      else if (documents.get(key)?.delete(document)) toMonitor({ kind: "gone", route, document });
    }
  });
  function reset(restored = false) {
    receiving.clear();
    confirming.clear();
    pending.clear();
    // Waking a previously verified address starts a new challenge, never restores a grant.
    if (restored) {
      for (const route of dormant.values()) send(route.user, route.monitor, { kind: "wake", route });
      dormant.clear();
    }
    for (const [key, route] of live) {
      if (!restored && !stopped) dormant.set(key, route);
      send(route.user, route.monitor, { kind: "renew", route });
    }
    live.clear();
    legacy.clear();
    documents.clear();
  }
  return { reset, stop() { stopped = true; reset(); off(); closed(); } };
}
