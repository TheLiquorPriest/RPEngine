// Written by `bun scripts/assistant/families.ts` from the family files in this folder, and again by the build: never by hand.
// Every family of the Assistant's tools, in name order.

import type { AssistantFamily } from "../kit";
import { family as chatsFamily } from "./chats";
import { family as connectionsFamily } from "./connections";
import { family as definitionsFamily } from "./definitions";
import { family as gmDeskFamily } from "./gm-desk";
import { family as loreOwnerFamily } from "./lore-owner";
import { family as ownerJobsFamily } from "./owner-jobs";
import { family as promptMapFamily } from "./prompt-map";
import { family as rulefilesFamily } from "./rulefiles";
import { family as runsFamily } from "./runs";
import { family as sessionsFamily } from "./sessions";
import { family as settingsFamily } from "./settings";
import { family as turnsFamily } from "./turns";
import { family as yourfilesFamily } from "./yourfiles";

export const FAMILIES: readonly AssistantFamily[] = [chatsFamily, connectionsFamily, definitionsFamily, gmDeskFamily, loreOwnerFamily, ownerJobsFamily, promptMapFamily, rulefilesFamily, runsFamily, sessionsFamily, settingsFamily, turnsFamily, yourfilesFamily];
