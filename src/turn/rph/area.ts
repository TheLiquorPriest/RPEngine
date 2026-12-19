// RPE Area for the embedded RPH 2.1.1 daemon (PLAN §1, 1.md W1).
// Mounts cleanly on default compose() with zero opt-in startup flags and drains on app.close().
import type { McpDomainAction } from "rp-harness";
import { carryForwardLegacySessions } from "./carry-forward";
import type { App, Area } from "../../app";
import { RPH_CHORD_KIND, rphRoutes } from "./routes";
import { createRphService, type RphHostToolBinding, type RphService } from "./service";

export type { RphService } from "./service";

export interface RphAreaOptions {
  finishImport(app: App, service: RphService, changed: boolean): Promise<void>;
  faux?: import("./service").RphServiceOptions["faux"];
  resolveChatFolders?: (user: string, chat: string) => Promise<{ character: string; chat: string } | null> | { character: string; chat: string } | null;
  resolveDefaultModel?: import("./service").RphServiceOptions["resolveDefaultModel"];
  hostTools?: RphHostToolBinding;
  domainMcpActions?: readonly McpDomainAction[];
}

export interface RphAreaHandle {
  readonly area: Area;
  ready(): Promise<void>;
  service(): RphService | null;
}

export function rphArea(options: RphAreaOptions): RphAreaHandle {
  let ready = Promise.resolve();
  let service: RphService | null = null;
  let closeLinks: (() => void) | undefined;

  const area: Area = {
    name: "rph",
    liveKinds: [RPH_CHORD_KIND],
    async mount(app) {
      const current = await createRphService({
        app,
        faux: options.faux,
        resolveChatFolders: options.resolveChatFolders,
        resolveDefaultModel: options.resolveDefaultModel,
        hostTools: options.hostTools,
        domainMcpActions: options.domainMcpActions,
      });
      service = current;
      try {
        // Join the daemon's in-flight SQLite scan before competing for the same catalog ids.
        const native = await current.daemon.migrateLegacy();
        await options.finishImport(app, current, native.indexed > 0 || (native.imported ?? 0) > 0);
        const mounted = rphRoutes(() => service, app.live);
        closeLinks = mounted.closeLinks;
        app.routes.add("rph", mounted.routes);
        ready = carryForwardLegacySessions({ app, service: current }).then(async carried => {
          if (carried.indexed > 0) await options.finishImport(app, current, true);
        }).catch(error => {
          app.log.warn("Legacy session indexing failed.", { error: String(error) });
        });
      } catch (error) {
        // The app only stops areas whose mount completed.
        closeLinks?.();
        await current.close();
        service = null;
        throw error;
      }
    },
    async stopping() {
      closeLinks?.();
      closeLinks = undefined;
      await ready;
      const current = service;
      service = null;
      if (current) await current.close();
    },
  };

  return { area, ready: () => ready, service: () => service };
}
