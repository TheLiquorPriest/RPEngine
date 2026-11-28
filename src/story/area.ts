// The story's registration with the application (plan §4.1): its tables, its settings and its routes, those of the quests and of the places among them.

import type { Area } from "../app";
import { placesOps, type PlacesOps, placesRoutes, type PlacesRoutesDeps } from "../places/routes";
import { PLACES_DEFAULTS, PLACES_SETTINGS } from "../places/settings";
import { questRoutes, type QuestRoutesDeps, questsOps, type QuestsOps } from "../quests/routes";
import { QUESTS_SETTINGS } from "../quests/settings";
import { storyOps, type StoryOps, storyRoutes, type StoryRoutesDeps } from "./routes";
import { HIDE_KIND, type HistoryHide } from "./hide";
import { hideRoutes } from "./hide/routes";
import { STORY_MIGRATIONS } from "./schema";
import { STORY_SETTINGS } from "./settings";

/**
 * What the story takes from the turn lane: the store its record is in, the guidance files and the settings in force for a chat, and the reads of the prompt's window and the story so far. The quests' `knows` rides with them, and the places' settings and what they read of the lore (the entries bound to a place and each as Lumiverse holds it now); with neither, a place shows no sources. And the hide of old messages in Lumiverse (plan 3.2.1 item 11), for its status and Unhide all.
 */
export type StoryTakes = Omit<StoryRoutesDeps, "writes" | "now"> & Pick<QuestRoutesDeps, "knows" | "quests"> & { places?: Partial<Pick<PlacesRoutesDeps, "settings" | "sources" | "cast">>; hide: HistoryHide };

/** `takes` is asked once the turn lane is mounted: the routes are made then. */
export function storyArea(takes: () => StoryTakes): Area {
  let ops: StoryOps | null = null;
  let hide: HistoryHide | null = null;
  let places: PlacesOps | null = null;
  let quests: QuestsOps | null = null;
  return {
    name: "story",
    tables: [{ area: "story", migrations: STORY_MIGRATIONS }],
    // How RPE's hide of a chat's old messages in Lumiverse ended (plan 3.2.1 item 11): its activity line shows a failure.
    liveKinds: [HIDE_KIND],
    settings: [...STORY_SETTINGS, ...PLACES_SETTINGS, ...QUESTS_SETTINGS],
    // What the Story, Places and Quests pages do, and the hide the Story page shows, as the Assistant's tools of the story, the places and the quests call them once the routes are made: the same ones the routes stand on.
    fills: {
      assistant: {
        story: () => {
          if (ops === null) throw new Error("The story is not mounted yet.");
          return ops;
        },
        hide: () => {
          if (hide === null) throw new Error("The story is not mounted yet.");
          return hide;
        },
        places: () => {
          if (places === null) throw new Error("The places are not mounted yet.");
          return places;
        },
        quests: () => {
          if (quests === null) throw new Error("The quests are not mounted yet.");
          return quests;
        },
      },
    },
    mounted: (at) => {
      const taken = takes();
      const deps: StoryRoutesDeps = { ...taken, writes: at.writes };
      ops = storyOps(deps);
      hide = taken.hide;
      at.routes.add("story", storyRoutes(deps));
      at.routes.add("history", hideRoutes(taken.hide));
      quests = questsOps(taken);
      at.routes.add("quests", questRoutes(taken));
      const placesDeps: PlacesRoutesDeps = { store: taken.store, writes: at.writes, files: taken.files, settings: taken.places?.settings ?? (async () => PLACES_DEFAULTS), ...(taken.places?.sources !== undefined ? { sources: taken.places.sources } : {}), ...(taken.places?.cast !== undefined ? { cast: taken.places.cast } : {}) };
      places = placesOps(placesDeps);
      at.routes.add("places", placesRoutes(placesDeps));
    },
  };
}
