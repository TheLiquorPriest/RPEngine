// The play panels' registration with the application (plan §4.1): their routes. They bring no
// tables: they read and write the chat's state through the store.

import type { Area } from "../app";
import { gmDesk, type GmDesk } from "./desk";
import { gmRoutes, gmThingsOps, type GmThingsOps } from "./gm-read";
import { mapTravelRoutes } from "./map-travel";
import { mapWalkRoutes } from "./map-walk";
import { OwnService, ownRoutes } from "./own";
import { playRoutes } from "./routes";
import { thingsRoutes } from "./things";
import { RulesService, rulesRoutes } from "./rules";
import { PlayService, type PlayDeps } from "./service";
import type { WorldService } from "../worlds/service";

/**
 * What the play panels take from the composition: the store each chat's state is in, whether a turn of a chat goes on, the guidance
 * folder holding their words, the guidance files in force for a chat (its history lines), the chat's settings they read, the turn
 * lane's requests, Lumiverse's own routes as him, and a writer of one setting at a chat's level (the old route's tidy-up switch).
 */
export type PlayTakes = Pick<PlayDeps, "store" | "turning" | "guidance" | "texts" | "settings" | "requests" | "lumiverse" | "writeChatSetting" | "nextMessagePending" | "deskUndo"> & {
  /** His worlds' service, which putting a rule set on a chat's world goes through. */
  worlds: WorldService;
};

/** `takes` is asked once the turn lane is mounted, whose store the panels read: the routes are made then. */
export function playArea(takes: () => PlayTakes): Area {
  let desk: GmDesk | null = null;
  let play: PlayService | null = null;
  let gmThings: GmThingsOps | null = null;
  return {
    name: "play",
    // The GM page's work as functions, the panels' service and the GM's reads of things, once the routes are made: what the Assistant's tools of the GM desk and of play call, the same the routes stand on.
    fills: {
      assistant: {
        gmdesk: () => {
          if (desk === null) throw new Error("The play routes are not made yet.");
          return desk;
        },
        play: () => {
          if (play === null) throw new Error("The play panels are not mounted yet.");
          return play;
        },
        gmthings: () => {
          if (gmThings === null) throw new Error("The play routes are not made yet.");
          return gmThings;
        },
      },
    },
    mounted: (at) => {
      const taken = takes();
      play = new PlayService({ writes: at.writes, live: at.live, log: at.log, db: at.db, ...taken });
      const own = new OwnService({ store: taken.store, writes: at.writes, live: at.live, guidance: taken.guidance });
      desk = gmDesk({ ...taken, workers: at.workers }, play, own);
      at.routes.add("play", playRoutes(play));
      at.routes.add("play-own", ownRoutes(own));
      at.routes.add("play-rules", rulesRoutes(new RulesService({ worlds: taken.worlds, store: taken.store, writes: at.writes, guidance: taken.guidance })));
      at.routes.add("play-things", thingsRoutes(taken.store));
      at.routes.add("play-map-walk", mapWalkRoutes(taken.store));
      at.routes.add("play-map-travel", mapTravelRoutes(taken.store));
      gmThings = gmThingsOps(taken);
      at.routes.add("play-gm", gmRoutes(taken, desk));
    },
  };
}
