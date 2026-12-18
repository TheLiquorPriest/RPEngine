// The cast's registration with the application (plan §4.1): its tables, its settings, its routes, and the views of everyone on stage it
// gives by name (`cast:stage(<views>)`, plan 3.2.2 §2.1.5): for the gm, the keeper and a referee, never for an agent that plays a
// character or a group. The hooks ask the areas' views before a character is looked up by its name, so `cast:stage(…)` names those on
// stage even in a chat with a character called Stage.

import type { RunScope, Scope } from "rp-harness/contracts";
import type { App, Area } from "../app";
import { stateChanged } from "../play/live";
import { countedOn, type Stage, stageAt, stageCues, stagesAt } from "../turn/stage";
import type { OnStage } from "./facts";
import { CAST_SETTINGS } from "./kit";
import { castOps, type CastOps, castRoutes, type CastRoutesDeps } from "./routes";
import { CAST_MIGRATIONS } from "./schema";
import { type SessionRoutesDeps, sessionRoutes } from "./session-routes";
import { sheetRoutes } from "./sheet-routes";
import { viewNames } from "./take-in";
import { castPresentViews, type CastViewName, type Layout } from "./views";

/**
 * What the cast takes from the turn lane: the store its records are in, the guidance files and the settings in force for a chat, the
 * sources as Lumiverse holds them now, the chat's standing sessions and agent definitions as the harness has them, and the parts in
 * force that lay its views out for a run.
 */
export type CastTakes = Omit<CastRoutesDeps, "writes" | "now" | "onStage" | "changed"> &
  Pick<SessionRoutesDeps, "standing" | "definitions"> & {
    /** The prompt parts in force for a run that lay out the views named, by view (`castLayouts`). */
    layouts(scope: Scope, names: readonly string[]): Promise<Partial<Record<CastViewName, Layout>>>;
  };

/** `cast:stage(<views>)`: the views named of everyone on stage. */
const CAST_STAGE = /^cast:stage\((.*)\)$/;

/** `takes` is asked once the turn lane is mounted: the routes are made then. */
export function castArea(takes: () => CastTakes): Area {
  let ops: CastOps | null = null;
  let stage: ((scope: RunScope, job: string | null, names: readonly string[]) => Promise<string>) | null = null;
  return {
    name: "cast",
    tables: [{ area: "cast", migrations: CAST_MIGRATIONS }],
    settings: CAST_SETTINGS,
    fills: {
      // What the Cast page does, as the Assistant's tools of the cast call it once the routes are made: the same functions the routes stand on.
      assistant: {
        cast: () => {
          if (ops === null) throw new Error("The cast is not mounted yet.");
          return ops;
        },
      },
      // Those on stage, by the views named, for an agent that plays nobody; an agent that plays a character or a group is given nothing by it.
      views: async (scope, agent, ref) => {
        const said = CAST_STAGE.exec(ref.trim());
        if (said?.[1] === undefined) return null;
        if (agent.plays !== undefined || stage === null) return "";
        return await stage(scope, agent.job ?? null, viewNames(said[1]));
      },
    },
    mounted: (at: App) => {
      const taken = takes();
      // Who was on stage, and how that was read, is the one reading of a stage the cast's facts count by (`src/turn/stage.ts`, `countedOn`).
      // Read for the Cast page and the Assistant's cast desk over a stretch of turns: a long fold of a state it reads runs on a worker thread
      // (`Store.afar`), the read made again going on from the turn it stopped at.
      const onStage: OnStage = async ({ user, chat }, turns) => {
        const read = new Map<string, Stage>();
        // The default perceptions page asks for one reply. stageAt checks the
        // existing stage cache before reconstructing the whole story path.
        if (turns.length === 1) {
          const turn = turns[0]!;
          const stage = await taken.store.afar(() => stageAt(taken.store, user, chat, turn));
          if (stage) read.set(turn, stage);
        } else await taken.store.afar(() => stagesAt(taken.store, user, chat, turns, read));
        return new Map([...read].map(([turn, stage]) => [turn, countedOn(stage)]));
      };
      const deps: CastRoutesDeps = { ...taken, onStage, writes: at.writes, changed: (chat) => stateChanged(at.live, chat) };
      ops = castOps(deps);
      // The settings as the Settings page reads and writes them, which the app area gives once every area is mounted.
      const configs = () => {
        const service = at.hooks.assistant.settings;
        if (service === undefined) throw new Error("The settings are not mounted: a session's profile cannot be read or written.");
        return service;
      };
      at.routes.add("cast", [...castRoutes(deps), ...sheetRoutes(deps), ...sessionRoutes({ ...deps, standing: taken.standing, definitions: taken.definitions, configs })]);
      stage = async (run, job, names) => {
        if (run.chat === undefined || taken.tokens === undefined) return "";
        const scope: Scope = { ...run, chat: run.chat };
        const { user, chat } = scope;
        const turn = scope.turn ?? null;
        const on = stageAt(taken.store, user, chat, turn);
        if (on === null || on.who.length === 0) return "";
        const [layouts, settings, tokens] = await Promise.all([taken.layouts(scope, names), taken.settings(user, chat), taken.tokens(user, chat)]);
        const views = await castPresentViews(names, { store: taken.store, user, chat, turn, job, present: on.who, cues: stageCues(on), sources: taken.sources, layouts, settings, tokens });
        return views.flatMap((view) => (view.text.trim() === "" ? [] : [view.text.trimEnd()])).join("\n\n");
      };
    },
  };
}
