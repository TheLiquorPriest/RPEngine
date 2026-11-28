// Written by `bun scripts/ui/gm-sections.ts` from the sections in this folder, and again by the build: never by hand.
// Every section of the GM page, in the order each declares.

import type { GmPageSection } from "./section";
import { section as moneySection } from "./money";
import { section as orgsSection } from "./orgs";
import { section as peopleSection } from "./people";

export const GM_SECTIONS: readonly GmPageSection[] = [moneySection, orgsSection, peopleSection].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
