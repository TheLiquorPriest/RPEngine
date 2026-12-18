// Build's registration with the application (plan §4.1): its tables, the typed routes of his worlds (`worlds-routes.ts`) and the chats that
// play them (`chats-routes.ts`), his jobs (`jobs/`) and his lore and secrecy tools (`lore/`). His worlds are the worlds area's
// (`src/worlds/area.ts`): Build takes the world service it hands out and writes no world file of its own. Its model jobs run as RPH jobs of no
// chat (`jobs/model.ts`): what their agents are given by name and the tools they hold are this area's fills.

import type { FilesPort, RunScope } from "rp-harness/contracts";
import type { JobsApi, JobView } from "../shared/host-contracts";
import type { Area } from "../app";
import type { WorldDoc } from "../shared/world";
import type { Store } from "../store";
import type { WorldService } from "../worlds/service";
import { worldLimitsOf } from "../worlds/area";
import { chatsRoutes } from "./chats-routes";
import { BUILD_MIGRATIONS } from "./schema";
import { worldsRoutes } from "./worlds-routes";
import { JOB_KIND, jobLimitsOf, mountJobs } from "./jobs/area";
import type { JobHome } from "./jobs/home";
import { JOB_SETTINGS } from "./jobs/limits";
import { BUILD_JOB_TOOLS, ModelJobs } from "./jobs/model";
import type { BuildBooks, BuildWrites } from "./lore/books";
import { IndexEntries, type WorldIndex } from "./lore/index-entry";
import { type LoreOwner, loreOwner } from "./lore/owner";
import { buildLoreOps, type BuildLoreOps, loreRoutes } from "./lore/routes";
import { type ChatMessage, BuildLore } from "./lore/service";

/**
 * What Build takes of his books from the composition: his books read through the door, the lore's one recorded writer, a chat's messages,
 * and the lore's index of the books a world reads.
 */
export interface BuildLoreTakes {
  books: BuildBooks;
  writes: BuildWrites;
  messages(user: string, chat: string): Promise<ChatMessage[]>;
  index(user: string, world: WorldDoc): Promise<WorldIndex>;
}

/**
 * What Build takes from the composition: the store a chat's revision is read from, the world service, his books, and RPH's jobs and files,
 * which its model jobs run on.
 */
export interface BuildTakes {
  store: Store;
  worlds: WorldService;
  lore: BuildLoreTakes;
  rph: { jobs: JobsApi; files: FilesPort; onJob: (listener: (job: JobView) => void) => () => void };
  /** Whether the Assistant's families reach a run (a thread, or a job he started himself): such a run of no chat reads the stored world its call names. */
  reaches(scope: RunScope): Promise<boolean>;
}

/** `takes` is asked once the turn lane is mounted, whose store Build serves over: the routes are made then. */
export function buildArea(takes: () => BuildTakes): Area {
  let service: WorldService | null = null;
  let jobs: JobHome | null = null;
  let models: ModelJobs | null = null;
  // His lore as functions, once the routes are made: what the Assistant's tools of his lore call, its reads (`owner`) and its other doings (`loreMoves`).
  let owner: LoreOwner | null = null;
  let loreMoves: BuildLoreOps | null = null;
  return {
    name: "build",
    tables: [{ area: "build", migrations: BUILD_MIGRATIONS }],
    settings: JOB_SETTINGS,
    liveKinds: [JOB_KIND],
    // A model job's input by name, and the tools its agent holds, once the area is mounted.
    fills: {
      views: async (scope, agent, ref) => (models === null ? null : await models.views(scope, agent, ref)),
      jobTools: { give: async (scope) => (models === null ? [] : await models.tools(scope)), names: BUILD_JOB_TOOLS },
      // His lore, his worlds and Build's jobs, as the Assistant's tools call them: the same functions, service and job home the routes use.
      assistant: {
        lorebuild: () => {
          if (owner === null) throw new Error("Build's lore routes are not made yet.");
          return owner;
        },
        worlds: () => {
          if (service === null) throw new Error("Build is not mounted yet.");
          return service;
        },
        buildJobs: () => {
          if (jobs === null) throw new Error("Build's jobs are not mounted yet.");
          return jobs;
        },
        // What Build's lore routes do to his lore (Make secret, the lore index entry, the secrecy moves), as the Assistant's tools of the lore call them.
        lorebooks: () => {
          if (loreMoves === null) throw new Error("Build's lore is not mounted yet.");
          return loreMoves;
        },
      },
    },
    mounted: async (at) => {
      const { lore, rph, ...deps } = takes();
      service = deps.worlds;
      at.routes.add("worlds", [...worldsRoutes(deps.worlds, (await worldLimitsOf(at)).bodyBytes), ...chatsRoutes(deps.worlds)]);
      const books = new BuildLore({ ...lore, worlds: deps.worlds, store: deps.store, db: at.db, queue: at.writes, log: at.log });
      const index = new IndexEntries({ db: at.db, queue: at.writes, worlds: deps.worlds, books: lore.books, writes: lore.writes, index: lore.index });
      owner = loreOwner(books, index);
      loreMoves = buildLoreOps(books, index);
      at.routes.add("lore", loreRoutes(books, index, owner, loreMoves));
      models = new ModelJobs({ rph, worlds: deps.worlds, books: lore.books, log: at.log, limits: () => jobLimitsOf(at), reaches: deps.reaches });
      jobs = await mountJobs(at, { store: deps.store, worlds: deps.worlds, more: models.runners() });
    },
    stopping: async () => {
      jobs?.stop();
      await jobs?.idle();
    },
  };
}
