// The agents' registration with the application (plan §4.1): their routes, over RPH's definitions, which the turn lane's harness holds.

import type { Area } from "../app";
import { type AgentsReads, agentsReads, agentsRoutes, type AgentsRoutesDeps } from "./routes";

/** `takes` is asked once the turn lane is mounted: the routes are made then. */
export function agentsArea(takes: () => AgentsRoutesDeps): Area {
  // The routes' own reads, made when the routes are, which the Assistant's tools call as those routes do.
  let reads: AgentsReads | null = null;
  const held = (): AgentsReads => {
    if (reads === null) throw new Error("The agents were read before every area was mounted.");
    return reads;
  };
  return {
    name: "agents",
    fills: { assistant: { agents: { list: (user, chat) => held().list(user, chat), tools: (user, chat, agent) => held().tools(user, chat, agent) } } },
    mounted: (at) => {
      const deps = takes();
      reads = agentsReads(deps);
      at.routes.add("agents", agentsRoutes(deps));
    },
  };
}
