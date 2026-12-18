// The app's own registration (plan §4.1): what the application itself adds to the areas' lists, its
// settings (the update's and the app's own limits), and the Settings routes over the whole registry.
// Its other routes are its own (`appRoutes`), made where the app opens. Mounted first, it tells the
// composition the app it is mounted in (`opened`), for what the composition hands the other areas.

import type { LumiverseAccounts } from "./accounts";
import type { App, Area } from "./app";
import { type BackupOps, backupOps, backupsRoutes } from "./backups-route";
import type { StoreCopier } from "./backup";
import { installFacts, SERVER_SETTINGS } from "./config";
import { PAGE_SETTINGS } from "./page-settings";
import { MCP_SERVER_SETTINGS } from "./mcp-settings";
import { serviceOps, type ServiceOps, serviceRoutes, type TurnsTimed } from "./service-routes";
import { signinDeps, signinRoutes } from "./signin-routes";
import { type SettingsDeps, type SettingsService, type SettingsWrite, settingsRoutes, settingsService } from "./settings-routes";
import { switchesRoutes } from "./switches-routes";
import type { SwitchesListing } from "./switches-listing";
import { UPDATE_SETTINGS } from "./update";

/** What the app area takes from the composition. */
export interface AppTakes {
  /** Told the app once it is mounted in it. */
  opened(app: App): void;
  /** Where a chat's levels are on disk, the model layer's connections, the agent definitions in force, and unread config keys / carry, from the areas that know them, for the Settings routes. */
  settings(app: App): Pick<SettingsDeps, "levels" | "everyLevel" | "connections" | "definitions" | "unread" | "carry" | "folderSettings">;
  /** What RPE asks of Lumiverse to sign a user in to the web app, from the door; none where RPE reaches no Lumiverse, and the sign-in with a Lumiverse account then says so. */
  accounts?: LumiverseAccounts;
  /** The latest turns' moments of a chat, or of all chats, for the Runtime page's timings. */
  turns?: TurnsTimed;
  /** What the files name that runs a command or calls out, looked at when RPE starts and before the list of what waits is read. */
  listing?: Pick<SwitchesListing, "look">;
  /** Each session's store copied through RPH, for the backups the app makes: open or not, none is left out. */
  stores?: StoreCopier;
}

export function appArea(takes?: AppTakes): Area {
  const listing = takes?.listing;
  // The Settings routes' own functions, made once every area is mounted, which the Assistant's settings tools call as those routes do.
  let settings: SettingsService | null = null;
  const service = (): SettingsService => {
    if (settings === null) throw new Error("The settings were read before every area was mounted.");
    return settings;
  };
  // What the service and backups routes do, as functions, made once the app is mounted: the Assistant's tools call them as the routes do.
  let running: ServiceOps | null = null;
  let kept: BackupOps | null = null;
  const serviceNow = (): ServiceOps => {
    if (running === null) throw new Error("The service's routes are not made yet.");
    return running;
  };
  const backupsNow = (): BackupOps => {
    if (kept === null) throw new Error("The backups' routes are not made yet.");
    return kept;
  };
  return {
    name: "app",
    settings: [...UPDATE_SETTINGS, ...SERVER_SETTINGS, ...PAGE_SETTINGS, ...MCP_SERVER_SETTINGS],
    fills: {
      // The app asks every area to look at the files before it reads the list of switches (the command line's, the page's).
      ...(listing === undefined ? {} : { listFiles: () => listing.look() }),
      ...(takes === undefined ? {} : { assistant: { settings: { read: (user: string, chat: string | null) => service().read(user, chat), write: (user: string, asked: SettingsWrite) => service().write(user, asked) }, service: serviceNow, backups: backupsNow } }),
    },
    ...(takes === undefined
      ? {}
      : {
          mount: (at: App) => {
            takes.opened(at);
            running = serviceOps(at, takes.turns);
            kept = backupOps(at.paths, at.now, takes.stores, at.auth, at.db);
            at.routes.add("service", serviceRoutes(at, takes.turns, running));
            at.routes.add("backups", backupsRoutes(at.paths, at.now, takes.stores, kept, at.auth, at.db));
            at.routes.add("switches", switchesRoutes(at.db, () => at.hooks.listFiles()));
            at.routes.add("signin", signinRoutes(signinDeps(at, takes.accounts ?? null)));
          },
          // Once every area is mounted: the levels and connections come from the tree and the turn lane.
          mounted: (at: App) => {
            const deps: SettingsDeps = { settings: at.settings, facts: () => installFacts(at.config, at.paths), ...takes.settings(at) };
            settings = settingsService(deps);
            at.routes.add("settings", settingsRoutes(deps));
          },
          // The server listens: what the user's files already name that runs a command or calls out is listed as waiting.
          started: async () => void (await listing?.look()),
        }),
  };
}
