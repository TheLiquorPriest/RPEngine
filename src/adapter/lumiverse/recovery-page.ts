import { isRecord, safeKey } from "../../shared/json";
import { hex, permitted, pinned, recoveryAddress, recoverySubject, type RecoveryObservation } from "../../shared/recovery";
import { RECOVERY, RECOVERY_LIFE_MS, isId, isKey, readRecoveryRequest, recoveryId, recoveryRoute, same, signRecovery, verifyRecovery, type RecoveryChallenge, type RecoveryCommand, type RecoveryFault, type RecoveryLink, type RecoveryResult, type RecoveryRoute } from "../../shared/recovery-wire";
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

interface Receipt {
  id: string;
  expires: number;
  worker: string;
}

/** Only the operation stamp survives replacement, scoped to this account, host, installation and signing key. */
export function recoveryPage(page: Page, browser: Browser = {
  origin: globalThis.location?.origin,
  fetch: (path, init) => fetch(path, init),
  storage: () => globalThis.sessionStorage,
}): RecoveryLink {
  let document = page.frontendSessionId;
  let installation = page.host?.extensionInstallationId;
  let pending = false;
  let ordinarySubject: string | null = null;
  const managed = new Set<string>();
  let keys: CryptoKeyPair | undefined;
  let status: { route: RecoveryRoute; observed: RecoveryObservation } | null = null;
  let prepared: { challenge: RecoveryChallenge; session: string } | null = null;
  let active: AbortController | undefined;

  function kept(slot: string): Receipt | null {
    const raw = browser.storage().getItem(slot);
    if (raw === null) return null;
    const receipt = JSON.parse(raw);
    if (!isRecord(receipt) || !isId(receipt.id) || !isId(receipt.worker) || typeof receipt.expires !== "number" || !Number.isSafeInteger(receipt.expires)) throw new Error();
    return { id: receipt.id, worker: receipt.worker, expires: receipt.expires };
  }

  async function verifyHost(signal: AbortSignal) {
    if (!safeKey(installation) || !/^[\w-]+$/.test(installation)) return { reason: "routing" } as const;
    const get = async (path: string): Promise<unknown> => {
      const res = await browser.fetch(path, { method: "GET", credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store", signal });
      if (!res.ok) throw new Error();
      return res.json();
    };
    // Neither independent host read needs to wait on the other.
    const [manifest, login] = await Promise.all([
      get("/api/v1/spindle/" + installation + "/manifest").catch(() => null),
      get("/api/auth/get-session").catch(() => null),
    ]);
    if (!isRecord(login) || !isRecord(login.user) || !safeKey(login.user.id) || !isRecord(login.session) || !safeKey(login.session.id)) return { reason: "authentication" } as const;
    if (!isRecord(manifest) || manifest.identifier !== EXTENSION_IDENTIFIER) return { reason: "unavailable" } as const;
    const user = login.user.id;
    const subject = await recoverySubject({ base: browser.origin, user, installation });
    const pins = manifest.rpeRecovery === undefined ? [] : manifest.rpeRecovery;
    if (!Array.isArray(pins) || pins.some((p) => !isRecord(p) || !isKey(p.subject) || !isKey(p.publicKey) || (p.scope !== "operator" && p.scope !== "user"))) return { reason: "unpaired" } as const;
    const matches = pins.filter((p) => p.subject === subject);
    const recognized = ["rpe", "managed", subject].join(":");
    const store = browser.storage();
    if (!matches.length && !managed.has(subject) && store.getItem(recognized) === null) return { reason: "unenrolled", subject, user } as const;
    if (matches.length !== 1) return { reason: "unpaired" } as const;
    managed.add(subject);
    store.setItem(recognized, "1");
    const address = await recoveryAddress(subject, matches[0].scope, matches[0].publicKey);
    const slot = ["rpe", "recovery", subject, matches[0].scope, matches[0].publicKey].join(":");
    return { manifest, address, slot, user, session: login.session.id } as const;
  }

  // Share only overlapping reads in this document. Never reuse a previous
  // account, manifest or session check for a prepared operation.
  let checking: { controller: AbortController; read: ReturnType<typeof verifyHost>; users: number } | undefined;
  async function preflight(signal: AbortSignal) {
    signal.throwIfAborted();
    if (!checking) {
      const controller = new AbortController();
      const read = verifyHost(controller.signal).finally(() => {
        if (checking?.controller === controller) checking = undefined;
      });
      checking = { controller, read, users: 0 };
    }
    const flight = checking;
    flight.users++;
    const cancelled = Promise.withResolvers<never>();
    const cancel = () => cancelled.reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await Promise.race([flight.read, cancelled.promise]);
    } finally {
      signal.removeEventListener("abort", cancel);
      if (!--flight.users && checking === flight) {
        checking = undefined;
        flight.controller.abort();
      }
    }
  }

  return {
    pending: () => pending,
    async ordinary(timeout) {
      const previous = ordinarySubject;
      if (active || pending || !previous) return false;
      try {
        const check = await preflight(AbortSignal.timeout(timeout));
        return check.reason === "unenrolled" && check.subject === previous && previous === ordinarySubject && !active && !pending;
      } catch { return false; }
    },
    cancel() {
      active?.abort();
      ordinarySubject = null;
      status = prepared = null;
    },
    async ask(intent, timeout, signal) {
      if (active) return failure("busy");
      // A status read can precede the host's document handshake. Bind each
      // missing identifier once, never retarget a prepared operation.
      if (intent === "status") {
        document ??= page.frontendSessionId;
        installation ??= page.host?.extensionInstallationId;
      }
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
      ordinarySubject = null;
      try {
        if (signal.aborted) return failure("stale");
        let command: RecoveryCommand;
        const expected = intent === "prepare" ? before?.route : intent === "confirm" ? offer?.challenge.route : undefined;
        const check = await (intent === "status" ? preflight : verifyHost)(controller.signal);
        if (controller.signal.aborted) return failure("stale");
        if (expected && check.user && check.user !== expected.user) return failure("authentication");
        if (check.reason) {
          if (check.reason === "unenrolled") {
            if (intent === "status") ordinarySubject = check.subject;
            pending = false;
          }
          return failure(check.reason);
        }
        const { user, manifest, address, slot, session } = check;
        if (intent === "confirm" && session !== offer?.session) return failure("authentication");
        if (expected && !(await pinned(manifest, expected))) return failure("unpaired");
        keys ??= await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
        const key = hex(await crypto.subtle.exportKey("raw", keys.publicKey));
        const receipt = kept(slot);
        const id = receipt?.id;
        pending = !!receipt;
        if (intent === "outcome") {
          if (!id) return failure("stale");
          command = { op: intent, id };
        } else if (intent === "status") {
          command = { op: intent };
        } else if (intent === "prepare") {
          const action = before && permitted(before.observed);
          if (!before || !action || id || Math.abs(Date.now() - before.observed.checkedAt) >= RECOVERY_LIFE_MS) return failure("stale");
          command = { op: intent, id: recoveryId(), action, boot: before.observed.boot, revision: before.observed.revision, worker: before.route.worker };
        } else {
          if (!offer || id || offer.challenge.expires <= Date.now()) return failure("stale");
          command = { op: intent, id: offer.challenge.id, challenge: offer.challenge.nonce, proof: await signRecovery(keys.privateKey, offer.challenge) };
        }
        const rid = recoveryId();
        const request = readRecoveryRequest({ rid, key, command });
        if (!request) return failure("stale");
        if (controller.signal.aborted) return failure("stale");
        if (intent === "confirm" && offer) {
          if (offer.challenge.expires <= Date.now()) return failure("stale");
          const { id, expires, route } = offer.challenge;
          browser.storage().setItem(slot, JSON.stringify({ id, expires, worker: route.worker }));
          if (kept(slot)?.id !== id) return failure("unavailable");
          pending = true;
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
            // A duplicate confirm can receive busy or stale before the original
            // reaches durable admission. Only a signed receipt lookup can settle ambiguity.
            if (result.kind === "error") return finish(result);
            function clear(id: string) {
              if (kept(slot)?.id !== id) return;
              browser.storage().removeItem(slot);
              pending = false;
            }
            if (result.kind === "absent" && command.op === "outcome" && receipt) {
              // Trust the monitor clock and worker stamp, never browser wall time.
              if (!Number.isSafeInteger(result.checkedAt) || (route.worker === receipt.worker && result.checkedAt < receipt.expires)) {
                return finish({ kind: "outcome", outcome: "pending" });
              }
              clear(receipt.id);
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
              if (["recovered", "fallback", "refused", "failed"].includes(result.outcome)) clear(command.id);
            } else return finish(failure("stale"));
            finish(result);
          }
          off = page.onBackendMessage((msg) => { void receive(msg).catch(() => finish(failure("unavailable"))); });
          page.sendToBackend({ recovery: RECOVERY, kind: "call", address, request });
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
