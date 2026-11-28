// Written by `bun scripts/assistant/families.ts` from the family files in this folder, and again by the build: never by hand.
// Every family of the Assistant's tools, in name order.

import type { AssistantFamily } from "../kit";
import { family as chatsFamily } from "./chats";
import { family as connectionsFamily } from "./connections";
import { family as definitionsFamily } from "./definitions";
import { family as docsFamily } from "./docs";
import { family as gmDeskFamily } from "./gm-desk";
import { family as loreOwnerFamily } from "./lore-owner";
import { family as ownerJobsFamily } from "./owner-jobs";
import { family as playerFamily } from "./player";
import { family as promptMapFamily } from "./prompt-map";
import { family as rulefilesFamily } from "./rulefiles";
import { family as runsFamily } from "./runs";
import { family as serviceFamily } from "./service";
import { family as sessionsFamily } from "./sessions";
import { family as settingsFamily } from "./settings";
import { family as storageFamily } from "./storage";
import { family as turnsFamily } from "./turns";
import { family as worldsFamily } from "./worlds";
import { family as yourfilesFamily } from "./yourfiles";

export const FAMILIES: readonly AssistantFamily[] = [chatsFamily, connectionsFamily, definitionsFamily, docsFamily, gmDeskFamily, loreOwnerFamily, ownerJobsFamily, playerFamily, promptMapFamily, rulefilesFamily, runsFamily, serviceFamily, sessionsFamily, settingsFamily, storageFamily, turnsFamily, worldsFamily, yourfilesFamily];
