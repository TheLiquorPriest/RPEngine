// The file tree's registration with the application (plan §4.1): its tables, its settings, the
// shipped level of the agents' files laid in the data folder, and its routes. The sizes of the chats'
// folders are kept as the tree is written, and checked against the disk in the background: once when the
// server starts for every chat not yet kept, and then every `storage.recheckHours`.

import { SHIPPED_GUIDANCE } from "rp-harness/helpers";
import { type Area, NO_OWNER } from "../app";
import { TREE_TABLES } from "./chats";
import { layDefaults } from "./defaults";
import { routeKit } from "./route-kit";
import { treeRoutes, type TreeRoutesDeps } from "./routes";
import { treeSettingsOf, TREE_SETTINGS } from "./settings";
import { RPE_GUIDANCE } from "./shipped";
import { ChatMeasurer } from "./storage";
import { type YourFiles, yourFiles } from "./service";
import { type StorageService, storageService } from "./storage-service";

/** What the tree takes from the turn lane: its chats and suggestions, whether a turn of a chat goes on, and the stack an agent gets. */
export type TreeTakes = Omit<TreeRoutesDeps, "files" | "db" | "writes" | "now" | "backups" | "copiesKept" | "measurer">;

/**
 * The shipped files are laid when the tree mounts, before the areas after it: the turn lane reads them as it is made. The
 * routes are made once the turn lane is mounted, from `takes`. A start that laid changes says, once it is up, how many of the
 * user's own files stand behind the shipped files it changed (D58): a count, in the log; the pages name them and offer the rest.
 */
export function treeArea(takes: () => TreeTakes): Area {
  let measurer: ChatMeasurer | null = null;
  let timer: Timer | undefined;
  let files: YourFiles | null = null;
  let storage: StorageService | null = null;
  /** The shipped files this start's lay changed or took away, by their paths below the shipped level. */
  let laid: string[] = [];
  return {
    name: "tree",
    tables: [TREE_TABLES],
    settings: TREE_SETTINGS,
    // The Files and Storage pages' work as functions, once the routes are made: what the Assistant's tools of the user's files and of what RPE keeps call.
    fills: {
      assistant: {
        yourfiles: () => {
          if (files === null) throw new Error("The tree's routes are not made yet.");
          return files;
        },
        storage: () => {
          if (storage === null) throw new Error("The tree's routes are not made yet.");
          return storage;
        },
      },
    },
    mount: async (at) => {
      // The record of what an update changed of the shipped files is the user's: the app opens only for one.
      const user = at.config.lumiverse.user;
      if (user === null) throw new Error(NO_OWNER);
      laid = (await layDefaults({ files: at.paths.files, scratch: at.paths.root, sources: { rph: SHIPPED_GUIDANCE, rpe: RPE_GUIDANCE }, writes: at.writes, user, now: at.now })).map((change) => change.path);
    },
    mounted: (at) => {
      const taken = takes();
      measurer = new ChatMeasurer({ files: at.paths.files, chats: taken.chats, now: at.now, failed: (chat, error) => at.log.warn("A chat's folder could not be measured for the Storage page.", { chat, error: error instanceof Error ? error.message : String(error) }) });
      const deps: TreeRoutesDeps = { files: at.paths.files, db: at.db, writes: at.writes, now: at.now, backups: at.paths.backups, copiesKept: at.config.database.copiesKept, measurer, ...taken };
      const kit = routeKit(deps);
      files = yourFiles(kit);
      storage = storageService(kit);
      at.routes.add("tree", treeRoutes(deps, kit));
    },
    started: async (at) => {
      const user = at.config.lumiverse.user;
      if (user === null || measurer === null) return;
      if (laid.length > 0 && files !== null) {
        // Not waited for: the count reads his levels' folders, and nothing of the start hangs on it.
        void files.standingBehind(user, laid).then(
          (behind) => at.log.info("This start laid shipped files an update changed.", { changed: laid.length, yoursBehind: behind }),
          (error: unknown) => at.log.warn("Your own files could not be read against the shipped files an update changed.", { error: error instanceof Error ? error.message : String(error) }),
        );
      }
      const check = async (): Promise<void> => {
        const { recheckHours } = await treeSettingsOf({ files: at.paths.files, character: null, chat: null }, at.log);
        await measurer?.requestStale(user, recheckHours * 3_600_000);
      };
      await check();
      timer = setInterval(() => void check(), 3_600_000);
      timer.unref();
    },
    stopping: () => {
      clearInterval(timer);
      timer = undefined;
    },
  };
}
