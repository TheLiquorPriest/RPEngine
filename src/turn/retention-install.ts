// Opt in only under the app's existing exclusive writer. The area precedes
// turn so that setup failures before takeAuthority also release the owner.
import type { App, Area } from "../app/app";
import { bindAuthority, type Admission, type AuthorityMount, type Enrollment, type Held, type RunnerRequest } from "./authority";
import { requireEvidence, same, type EvidenceHost } from "./evidence/scope";
import { mountRetention } from "./retention";
import { piPhysicalOwner, type AccountReader, type CreatorInventory } from "./retention-physical";
import { retentionIssuer, type RetentionOwner } from "./retention-issuer";

export type RetentionAuthority = Omit<AuthorityMount, "inventory" | "seat" | "store" | "catalog" | "pending" | "open" | "close">;
export type RetentionControl = Pick<Awaited<ReturnType<typeof mountRetention>>, "refresh" | "provenance" | "firstTalk">;
type ReceiptHook = (held: Admission | Enrollment, origin: Parameters<EvidenceHost["provenance"]>[2],
  proof: NonNullable<ReturnType<EvidenceHost["provenance"]>>, destination?: Held["destination"]) => void;
// Only the account adapter sees the saved sign-in. A successful check
// covers initial empty ownership, never a thread, operation or receipt.
export type CheckInstallation = () => Promise<{ current(): boolean; unchanged(): Promise<boolean> }>;
export type Installation = {
  check: CheckInstallation;
  chat(id: string, signal: AbortSignal): Promise<{ current(): boolean; attached?(): boolean; place(): Promise<void> }>;
};
export type RetentionConnect = (app: App, signal: AbortSignal, installation?: Installation) => Promise<{
  owner: RetentionOwner;
  authority: RetentionAuthority;
  record?: ReceiptHook;
  installed?(control: RetentionControl): void;
}>;

// Called only by the opted-in composition. Give the destination authority
// the same authenticated owner whose enrollment the lane will observe.
export function piRetention(connect: (app: App, signal: AbortSignal) => Promise<{
  account: AccountReader;
  inventory: CreatorInventory;
  authority(owner: RetentionOwner): RetentionAuthority;
  record?: ReceiptHook;
  installed?(control: RetentionControl): void;
}>): RetentionConnect {
  return async (app, signal) => {
    const input = await connect(app, signal);
    const owner = await piPhysicalOwner(app, input.account, input.inventory, signal);
    try {
      return { owner, authority: input.authority(owner), record: input.record, installed: input.installed?.bind(input) };
    } catch (error) {
      await owner.close();
      throw error;
    }
  };
}

export async function installRetention(app: App, connect: RetentionConnect) {
  app.builds.stopping.throwIfAborted();
  const signal = app.builds.withdrawing;
  signal.throwIfAborted();
  const input = await connect(app, signal);
  const issuer = retentionIssuer(app, input.owner);
  try {
    const mounted = await mountRetention(app, issuer, signal, input.owner.durable);
    try {
      const { authority } = input;
      const { refresh, provenance, firstTalk, ...inventory } = mounted;
      // A runner has its own enrollment. Neither its selector nor a stored
      // receipt can replace the facts held by the original issuer.
      function guard<T extends Admission | Enrollment>(
        held: Pick<Held, "provenance" | "release"> & Partial<Pick<Held, "destination">> & { current(db: App["db"]): T | undefined },
        stop: AbortSignal, request?: RunnerRequest,
      ) {
        let released = false;
        function release() {
          if (released) return;
          released = true;
          held.release();
        }
        try {
          requireEvidence(!stop.aborted && !signal.aborted, "forbidden");
          const read = held.current;
          const prove = held.provenance;
          const destination = held.destination;
          const original = structuredClone<Admission | Enrollment | undefined>(read.call(held, app.db));
          requireEvidence(original && typeof prove === "function", "unavailable");
          const { scope, store, root } = "request" in original ? original.request : original;
          const owner = { user: scope.user, chat: scope.chat, session: root };
          // Retain the original seat, never a fresh lease at the same address.
          // Its bound current() revalidates the writer on every observation.
          const seat = inventory.seat(owner);
          const writer = seat?.current();
          requireEvidence(seat && writer && writer.store === store && (!request ||
            "request" in original && same(request, original.request) && writer.writer === request.writer &&
            writer.generation === scope.generation && writer.attempt === scope.path.attempt), "forbidden");
          let withdrawn = false;
          const active = () => !withdrawn && !released && !stop.aborted && !signal.aborted &&
            held.current === read && held.provenance === prove && held.destination === destination;
          const sampleWriter = () => {
            const identity = active() && seat.current();
            if (identity && Bun.deepEquals(identity, writer, true) && active()) return identity;
            withdrawn = true;
          };
          const observe = (db: App["db"]) => {
            if (db !== app.db || !active()) return;
            const facts = read.call(held, db);
            const identity = facts && Bun.deepEquals(facts, original, true) && sampleWriter();
            if (identity) return { facts, writer: identity };
            withdrawn = true;
          };
          const current = (db: App["db"]) => observe(db)?.facts;
          requireEvidence(same(current(app.db), original) && active(), "forbidden");
          const checked: EvidenceHost["provenance"] = (db, who, origin) => {
            if (!same(who, scope) || !current(db)) return;
            const closure = structuredClone(prove.call(held, db, who, origin));
            if (!closure || !current(db)) return;
            // Keep the producer's closure separate from the session pins
            // added by the mounted inventory. Reopen checks both again.
            const proof = provenance(() => closure)(db, who, origin);
            if (proof && current(db)) {
              input.record?.(original, origin, closure, destination?.bind(held));
              if (current(db)) return proof;
            }
          };
          return { methods: { current, provenance: checked, release }, observe, sampleWriter };
        } catch (error) {
          release();
          throw error;
        }
      }
      const enroll = authority.enroll;
      const binding: AuthorityMount = {
        ...authority, ...inventory, taskProvenance: provenance,
        async hold(locator, stop) {
          const held = await authority.hold(locator, stop);
          if (held) return { ...held, ...guard(held, stop).methods };
        },
        async enroll(request, stop) {
          if (!enroll) return;
          const original = structuredClone(request);
          const held = await enroll.call(authority, request, stop);
          if (held) return { ...held, ...guard(held, stop, original).methods };
        },
      };
      bindAuthority(app, binding, async (lookup, stop) => {
        const held = await authority.hold(lookup, stop);
        if (!held) return;
        const { observe, methods, sampleWriter } = guard(held, stop);
        return { held: { ...held, ...methods }, observe, sampleWriter };
      });
      input.installed?.({ refresh, provenance, firstTalk });
      signal.throwIfAborted();
      return mounted.close;
    } catch (error) {
      await mounted.close();
      throw error;
    }
  } catch (error) {
    await issuer.close();
    throw error;
  }
}

export function retentionArea(connect: RetentionConnect): Area {
  const close = new WeakMap<App, () => Promise<void>>();
  return {
    name: "retention",
    async mount(app) { close.set(app, await installRetention(app, connect)); },
    async stopping(app) { await close.get(app)?.(); },
  };
}
