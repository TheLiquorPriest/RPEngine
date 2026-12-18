// The agents' registration with the application (plan §4.1): their routes, over RPH's definitions, which the turn lane's harness holds.

import type { Area } from "../app";
import { type AgentsReads, agentsReads, agentsRoutes, type AgentsRoutesDeps } from "./routes";
import { AGENT_SETTINGS } from "./settings";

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
    settings: AGENT_SETTINGS,
    fills: {
      assistant: {
        agents: {
          list: (user, chat, run) => held().list(user, chat, run),
          tools: (user, chat, agent, run) => held().tools(user, chat, agent, run),
          detail: (user, chat, agent, run) => held().detail(user, chat, agent, run),
          writeKey: (user, ask) => held().writeKey(user, ask),
          writePart: (user, ask) => held().writePart(user, ask),
          generalRuns: (user, chat) => held().generalRuns(user, chat),
          laySkill: (user, ask) => held().laySkill(user, ask),
          copyAgent: (user, ask) => held().copyAgent(user, ask),
        },
      },
    },
    mounted: (at) => {
      const deps = takes();
      reads = agentsReads(deps);
      at.routes.add("agents", agentsRoutes(deps));
    },
  };
}
