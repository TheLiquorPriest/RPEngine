// Written by `bun scripts/assistant/families.ts` from the family files in this folder, and again by the build: never by hand.
// Every family of the Assistant's tools, in name order.

import type { AssistantFamily } from "../kit";
import { family as chatsFamily } from "./chats";
import { family as connectionsFamily } from "./connections";
import { family as definitionsFamily } from "./definitions";
import { family as docsFamily } from "./docs";
import { family as rulefilesFamily } from "./rulefiles";
import { family as serviceFamily } from "./service";
import { family as sessionsFamily } from "./sessions";
import { family as settingsFamily } from "./settings";
import { family as storageFamily } from "./storage";
import { family as yourfilesFamily } from "./yourfiles";

export const FAMILIES: readonly AssistantFamily[] = [chatsFamily, connectionsFamily, definitionsFamily, docsFamily, rulefilesFamily, serviceFamily, sessionsFamily, settingsFamily, storageFamily, yourfilesFamily];
