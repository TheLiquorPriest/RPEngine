import { isRecord, safeKey } from "../../shared/json";
import { hex, permitted, pinned, type RecoveryObservation } from "../../shared/recovery";
import { RECOVERY, isId, readRecoveryRequest, recoveryId, recoveryRoute, same, signRecovery, verifyRecovery, type RecoveryChallenge, type RecoveryCommand, type RecoveryFault, type RecoveryLink, type RecoveryResult, type RecoveryRoute } from "../../shared/recovery-wire";
import { EXTENSION_IDENTIFIER } from "./pipe-wire";

interface Page {
  host?: { extensionInstallationId: string };
  frontendSessionId?: string;
  sendToBackend(payload: unknown): void;
  onBackendMessage(handler: (payload: unknown) => void): () => void;
}

interface Browser {
  origin: string;
  fetch(path: string, init: RequestInit): Promise<Response>;
  storage(): Pick<Storage, "getItem" | "removeItem" | "setItem">;
}

const failure = (reason: RecoveryFault): RecoveryResult => ({ kind: "error", reason });

/** Created afresh for each drawer mount. Only a receipt id survives document replacement. */
export function recoveryPage(page: Page, browser: Browser = {
  origin: globalThis.location?.origin,
  fetch: (path, init) => fetch(path, init),
  storage: () => globalThis.sessionStorage,
}): RecoveryLink {
  const document = page.frontendSessionId;
  const installation = page.host?.extensionInstallationId;
  const receipt = "rpe:recovery:" + installation;
  let keys: CryptoKeyPair | undefined;
  let status: { route: RecoveryRoute; observed: RecoveryObservation } | null = null;
  let prepared: { challenge: RecoveryChallenge; session: string } | null = null;
  let active: AbortController | undefined;

  function kept() {
    try {
      const id = browser.storage().getItem(receipt);
      return isId(id) ? id : null;
    } catch { return null; }
  }

  return {
    pending: () => kept() !== null,
    cancel() {
      active?.abort();
      status = prepared = null;
    },
    async ask(intent, timeout, signal) {
      if (active) return failure("busy");
      if (!isId(document) || !safeKey(installation) || !/^[\w-]+$/.test(installation) || !globalThis.crypto?.subtle) return failure("routing");
      const controller = new AbortController();
      active = controller;
      const timer = setTimeout(() => controller.abort(), timeout);
      const abort = () => controller.abort();
      signal.addEventListener("abort", abort);
      const before = status;
      const offer = prepared;
      status = prepared = null;
      let off: (() => void) | undefined;
      const get = async (path: string): Promise<unknown> => {
        const res = await browser.fetch(path, { method: "GET", credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store", signal: controller.signal });
        if (!res.ok) throw new Error();
        return res.json();
      };
      try {
        if (signal.aborted) return failure("stale");
        keys ??= await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
        const key = hex(await crypto.subtle.exportKey("raw", keys.publicKey));
        let command: RecoveryCommand;
        const id = kept();
        if (intent === "outcome") {
          if (!id) return failure("stale");
          command = { op: intent, id };
        } else if (intent === "status") {
          command = { op: intent };
        } else if (intent === "prepare") {
          const action = before && permitted(before.observed);
          if (!before || !action || id) return failure("stale");
          command = { op: intent, id: recoveryId(), action, boot: before.observed.boot, revision: before.observed.revision, worker: before.route.worker };
        } else {
          if (!offer || id || offer.challenge.expires <= Date.now()) return failure("stale");
          command = { op: intent, id: offer.challenge.id, challenge: offer.challenge.nonce, proof: await signRecovery(keys.privateKey, offer.challenge) };
        }
        const rid = recoveryId();
        const request = readRecoveryRequest({ rid, key, command });
        if (!request) return failure("stale");
        const expected = intent === "prepare" ? before?.route : intent === "confirm" ? offer?.challenge.route : undefined;
        const manifest = await get("/api/v1/spindle/" + installation + "/manifest").catch(() => null);
        // Last browser check before sending. Never put session material on the recovery channel.
        const login = await get("/api/auth/get-session").catch(() => null);
        if (!isRecord(login) || !isRecord(login.user) || !safeKey(login.user.id) || !isRecord(login.session) || !safeKey(login.session.id)) return failure("authentication");
        if (!isRecord(manifest)) return failure("unavailable");
        if (manifest.identifier !== EXTENSION_IDENTIFIER || !Array.isArray(manifest.rpeRecovery)) return failure("unpaired");
        const user = login.user.id;
        const session = login.session.id;
        if ((expected && expected.user !== user) || (intent === "confirm" && session !== offer?.session)) return failure("authentication");
        if (expected && !(await pinned(manifest, expected))) return failure("unpaired");
        if (controller.signal.aborted) return failure("stale");
        if (intent === "confirm" && offer) {
          if (offer.challenge.expires <= Date.now()) return failure("stale");
          browser.storage().setItem(receipt, offer.challenge.id);
          if (kept() !== offer.challenge.id) return failure("unavailable");
        }

        return await new Promise<RecoveryResult>((resolve) => {
          let taken = false;
          const finish = (result: RecoveryResult) => { taken = true; resolve(result); };
          controller.signal.addEventListener("abort", () => finish(failure("monitor")), { once: true });
          async function receive(msg: unknown) {
            if (taken || !isRecord(msg) || msg.recovery !== RECOVERY) return;
            if (msg.kind === "fault" && msg.document === document && msg.rid === rid) {
              return finish(failure(msg.reason === "permission" || msg.reason === "unpaired" ? msg.reason : "monitor"));
            }
            const body = msg.body;
            if (msg.kind !== "signed" || !isRecord(body) || body.kind !== "answer" || body.document !== document || !same(body.request, request)) return;
            const route = body.route;
            if (!recoveryRoute(route) || route.installation !== installation || route.user !== user || route.base !== browser.origin ||
              (expected && !same(route, expected)) || !(await pinned(manifest, route)) || !(await verifyRecovery(route.publicKey, body, msg.signature))) return;
            if (taken || controller.signal.aborted) return;
            const result = body.result as RecoveryResult;
            if (result.kind === "error") {
              if (command.op === "confirm" && result.reason !== "unavailable" && kept() === command.id) browser.storage().removeItem(receipt);
              return finish(result);
            }
            if (result.kind === "status" && command.op === "status") {
              if (result.verified) status = { route, observed: result.observed };
            } else if (result.kind === "prepared" && command.op === "prepare") {
              const c = result.challenge;
              if (!same(c.route, route) || c.document !== document || c.key !== key || c.id !== command.id || !isId(c.nonce) ||
                c.observed.boot !== command.boot || c.observed.revision !== command.revision || permitted(c.observed) !== command.action || c.expires <= Date.now()) return finish(failure("stale"));
              prepared = { challenge: c, session };
            } else if (result.kind === "outcome" && (command.op === "confirm" || command.op === "outcome")) {
              if (result.outcome !== "pending" && result.outcome !== "unknown" && kept() === command.id) browser.storage().removeItem(receipt);
            } else return finish(failure("stale"));
            finish(result);
          }
          off = page.onBackendMessage((msg) => { void receive(msg).catch(() => finish(failure("unavailable"))); });
          page.sendToBackend({ recovery: RECOVERY, kind: "call", request });
        });
      } catch {
        return failure("unavailable");
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        off?.();
        active = undefined;
      }
    },
  };
}
