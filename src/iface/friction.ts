// The `friction` tool (`4.01.md` §8.2 "Friction", `4.01-means.md` §4.11, task 4.70 (c)):
// records on the current turn's ledger a place where the engine was in the story's way
// (`surface`, `needed`, `instead`), mutating nothing in the world, story, or cast state.
// Within reach of every head, referee, and keeper (no `right` and no `lane`), and listed on
// the Turn page under "The engine's faults", where the user may strike any line.

import type { JsonObject } from "rp-harness/contracts";
import { TEXT, type ToolSpec } from "./kit";

function nonBlank(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export const FRICTION: ToolSpec = {
  name: "friction",
  family: "state",
  tier: "read",
  reading: false,
  ownWorld: true,
  properties: {
    surface: TEXT,
    needed: TEXT,
    instead: TEXT,
  },
  required: ["surface", "needed", "instead"],
  example: {
    surface: "world_apply (stage)",
    needed: "Record a moving carriage's cabin interior with passengers seated",
    instead: "Called place and map_lay separately, then placed each passenger one by one",
  },
  async run(args: JsonObject, call) {
    const reply = call.reply();
    const surface = nonBlank(args.surface);
    const needed = nonBlank(args.needed);
    const instead = nonBlank(args.instead);
    if (surface === "" || needed === "" || instead === "") {
      return reply.line("friction_needs", {}).fail();
    }

    const by = call.agent.key ?? call.agent.definition;
    const at = call.deps.now?.() ?? Date.now();
    const rawTurn =
      call.scope.turn ??
      call.deps.store
        .path(call.scope.chat)
        .findLast((e) => e.turn !== null)
        ?.turn;
    const turn = typeof rawTurn === "string" && rawTurn !== "" ? rawTurn : undefined;

    let id: string | undefined;
    if (call.deps.recordFriction !== undefined && turn !== undefined) {
      const recorded = await call.deps.recordFriction({
        user: call.scope.user,
        chat: call.scope.chat,
        turn,
        surface,
        needed,
        instead,
        by,
        at,
      });
      if (typeof recorded === "string" && recorded !== "") id = recorded;
    }

    reply.line("friction_kept", { surface });
    return reply.data({
      recorded: true,
      surface,
      needed,
      instead,
      by,
      at,
      ...(turn !== undefined ? { turn } : {}),
      ...(id !== undefined ? { id } : {}),
    });
  },
};
