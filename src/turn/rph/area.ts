// RPE Area for the embedded RPH 2.1.1 daemon (PLAN §1, 1.md W1).
// Mounts cleanly on default compose() with zero opt-in startup flags and drains on app.close().
import type { McpDomainAction } from "rp-harness";
import { carryForwardLegacySessions } from "./carry-forward";
import type { Area } from "../../app";
import { RPH_CHORD_KIND, rphRoutes } from "./routes";
import { createRphService, type RphHostToolBinding, type RphService } from "./service";

export type { RphService } from "./service";

export interface RphAreaOptions {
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

export function rphArea(options: RphAreaOptions = {}): RphAreaHandle {
  let ready = Promise.resolve();
  let service: RphService | null = null;
  let closeLinks: (() => void) | undefined;

  const area: Area = {
    name: "rph",
    liveKinds: [RPH_CHORD_KIND],
    async mount(app) {
      service = await createRphService({
        app,
        faux: options.faux,
        resolveChatFolders: options.resolveChatFolders,
        resolveDefaultModel: options.resolveDefaultModel,
        hostTools: options.hostTools,
        domainMcpActions: options.domainMcpActions,
      });
      ready = carryForwardLegacySessions({ app, service }).then(() => {}, error => {
        app.log.warn("Legacy session indexing failed.", { error: String(error) });
      });
      const mounted = rphRoutes(() => service, app.live);
      closeLinks = mounted.closeLinks;
      app.routes.add("rph", mounted.routes);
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
