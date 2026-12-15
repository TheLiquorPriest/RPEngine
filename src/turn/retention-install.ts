// Opt in only under the app's existing exclusive writer. The area precedes
// turn so that setup failures before takeAuthority also release the owner.
import type { App, Area } from "../app/app";
import { bindAuthority, type AuthorityMount, type Held } from "./authority";
import { requireEvidence, same, type EvidenceHost } from "./evidence/scope";
import { mountRetention } from "./retention";
import { retentionIssuer, type RetentionOwner } from "./retention-issuer";

type Input = Omit<AuthorityMount, "inventory" | "seat" | "store" | "catalog" | "pending" | "open" | "close" | "hold">;
export interface RetentionAuthority extends Input {
  hold(...args: Parameters<AuthorityMount["hold"]>): Promise<(Held & Pick<EvidenceHost, "provenance">) | undefined>;
}
export type RetentionControl = Pick<Awaited<ReturnType<typeof mountRetention>>, "refresh" | "provenance">;
export type RetentionConnect = (app: App, signal: AbortSignal) => Promise<{
  owner: RetentionOwner;
  authority: RetentionAuthority;
  installed?(control: RetentionControl): void;
}>;

export async function installRetention(app: App, connect: RetentionConnect) {
  const signal = app.builds.stopping;
  signal.throwIfAborted();
  const input = await connect(app, signal);
  const issuer = retentionIssuer(app, input.owner);
  try {
    const mounted = await mountRetention(app, issuer, signal);
    try {
      const { authority } = input;
      const { refresh, provenance, ...inventory } = mounted;
      const binding = {
        ...authority, ...inventory,
        async hold(...args: Parameters<AuthorityMount["hold"]>) {
          const held = await authority.hold(...args);
          if (!held) return;
          try {
            const original = structuredClone(held.current(app.db));
            requireEvidence(original && typeof held.provenance === "function", "unavailable");
            let released = false;
            const active = () => {
              if (released || args[1].aborted || signal.aborted) return false;
              const now = held.current(app.db);
              return !!now && same(now, original);
            };
            return {
              ...held,
              provenance: provenance((db, scope, origin) => {
                if (!active() || !same(scope, original.scope)) return;
                const proof = held.provenance(db, scope, origin);
                if (active()) return proof;
              }),
              release() {
                if (released) return;
                released = true;
                held.release();
              },
            };
          } catch (error) {
            held.release();
            throw error;
          }
        },
      };
      bindAuthority(app, binding);
      input.installed?.({ refresh, provenance });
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
