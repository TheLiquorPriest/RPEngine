import { EXTENSION_IDENTIFIER } from "../adapter/lumiverse/pipe-wire";
import { RECOVERY, isId, readRecoveryRequest, recoveryId, recoveryRoute, same, verifyRecovery, type RecoveryFault, type RecoveryRoute, type WorkerMessage } from "../shared/recovery-wire";
import { isRecord, safeKey } from "../shared/json";
import { pinned } from "../shared/recovery";
import { missing } from "./permissions";
import type { ExtSpindle } from "./spindle";

export function startRecoveryWorker(spindle: ExtSpindle) {
  const live = new Map<string, RecoveryRoute>();
  const pending = new Map<string, RecoveryRoute>();
  const installation = spindle.host?.extensionInstallationId;
  const routing = () => spindle.host?.capabilities["frontend-session-routing-v1"] === 1 && spindle.manifest?.identifier === EXTENSION_IDENTIFIER && safeKey(installation);
  // A close may arrive while the worker is awaiting a grant lookup.
  const receiving = new Set<{ user: string; document: string }>();
  let stopped = false;
  function send(user: string, document: string, data: object) {
    if (!stopped && routing() && isId(document)) spindle.sendToFrontend({ recovery: RECOVERY, ...data }, user, { frontendSessionId: document });
  }
  function toMonitor(message: WorkerMessage) {
    const { user, monitor } = message.route;
    send(user, monitor, message);
  }

  async function receive(p: Record<string, unknown>, sender: { user: string; document: string }) {
    const { user, document } = sender;
    const fault = (reason: RecoveryFault) => {
      if (isRecord(p.request) && isId(p.request.rid)) send(user, document, { kind: "fault", document, rid: p.request.rid, reason });
    };
    if (!routing() || !installation) return;
    const grants = await spindle.permissions.getGranted();
    if (!receiving.has(sender)) return;
    if (missing(grants).length) {
      // A host-side revoke may precede the permissions event. Never revive this epoch on a later grant.
      reset();
      return fault("permission");
    }
    if (p.kind === "hello" && isRecord(p.binding)) {
      // Select the account, installation and address exclusively from the host.
      const { base, scope, publicKey } = p.binding;
      const route = { base, scope, publicKey, user, installation, monitor: document, epoch: p.epoch, worker: recoveryId() };
      if (!recoveryRoute(route) || !(await pinned(spindle.manifest, route)) || !receiving.has(sender)) return;
      pending.set(user, route);
      toMonitor({ kind: "challenge", route });
      return;
    }
    if (p.kind === "signed" && isRecord(p.body)) {
      const body = p.body;
      const registration = body.kind === "register";
      const routes = registration ? pending : live;
      const route = routes.get(user);
      if (!route || document !== route.monitor || !same(route, body.route) || !(await verifyRecovery(route.publicKey, body, p.signature)) || routes.get(user) !== route) return;
      if (registration) {
        pending.delete(user);
        live.set(user, route);
        toMonitor({ kind: "ready", route });
      } else if (isId(body.document) && body.document !== document) {
        if (body.kind === "answer") send(user, body.document, { kind: "signed", body, signature: p.signature });
        if (body.kind === "check" && isId(body.nonce)) {
          toMonitor({ kind: "checked", route, nonce: body.nonce });
        }
      }
      return;
    }
    if (p.kind !== "call") return;
    const request = readRecoveryRequest(p.request);
    if (!request) return;
    const route = live.get(user);
    if (!route) return fault(Array.isArray(spindle.manifest?.rpeRecovery) ? "monitor" : "unpaired");
    if (document === route.monitor) return;
    toMonitor({ kind: "request", route, document, request });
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
    for (const sender of receiving) if (sender.user === user && sender.document === document) receiving.delete(sender);
    if (pending.get(user)?.monitor === document) pending.delete(user);
    const route = live.get(user);
    if (!route) return;
    if (route.monitor === document) live.delete(user);
    else toMonitor({ kind: "gone", route, document });
  });
  function reset() {
    receiving.clear();
    pending.clear();
    for (const route of live.values()) send(route.user, route.monitor, { kind: "renew", route });
    live.clear();
  }
  return { reset, stop() { stopped = true; reset(); off(); closed(); } };
}
