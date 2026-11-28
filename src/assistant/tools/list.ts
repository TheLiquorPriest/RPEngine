// Written by `bun scripts/assistant/families.ts` from the family files in this folder, and again by the build: never by hand.
// Every family of the Assistant's tools, in name order.

import type { AssistantFamily } from "../kit";
import { family as chatsFamily } from "./chats";
import { family as yourfilesFamily } from "./yourfiles";

export const FAMILIES: readonly AssistantFamily[] = [chatsFamily, yourfilesFamily];
