// The cast's registration with the application (plan §4.1): its tables, its settings and its routes.

import type { Area } from "../app";
import { stateChanged } from "../play/live";
import { countedOn, type Stage, stagesAt } from "../turn/stage";
import type { OnStage } from "./facts";
import { CAST_SETTINGS } from "./kit";
import { castOps, type CastOps, castRoutes, type CastRoutesDeps } from "./routes";
import { CAST_MIGRATIONS } from "./schema";
import { sheetRoutes } from "./sheet-routes";

/** What the cast takes from the turn lane: the store its records are in, the guidance files and the settings in force for a chat, and the sources as Lumiverse holds them now. */
export type CastTakes = Omit<CastRoutesDeps, "writes" | "now" | "onStage" | "changed">;

/** `takes` is asked once the turn lane is mounted: the routes are made then. */
export function castArea(takes: () => CastTakes): Area {
  let ops: CastOps | null = null;
  return {
    name: "cast",
    tables: [{ area: "cast", migrations: CAST_MIGRATIONS }],
    settings: CAST_SETTINGS,
    // What the Cast page does, as the Assistant's tools of the cast call it once the routes are made: the same functions the routes stand on.
    fills: {
      assistant: {
        cast: () => {
          if (ops === null) throw new Error("The cast is not mounted yet.");
          return ops;
        },
      },
    },
    mounted: (at) => {
      const taken = takes();
      // Who was on stage, and how that was read, is the one reading of a stage the cast's facts count by (`src/turn/stage.ts`, `countedOn`).
      // Read for the Cast page and the Assistant's cast desk over a stretch of turns: a long fold of a state it reads runs on a worker thread
      // (`Store.afar`), the read made again going on from the turn it stopped at.
      const onStage: OnStage = async ({ user, chat }, turns) => {
        const read = new Map<string, Stage>();
        await taken.store.afar(() => stagesAt(taken.store, user, chat, turns, read));
        return new Map([...read].map(([turn, stage]) => [turn, countedOn(stage)]));
      };
      const deps: CastRoutesDeps = { ...taken, onStage, writes: at.writes, changed: (chat) => stateChanged(at.live, chat) };
      ops = castOps(deps);
      at.routes.add("cast", [...castRoutes(deps), ...sheetRoutes(deps)]);
    },
  };
}
