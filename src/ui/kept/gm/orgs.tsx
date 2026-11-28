// GM → Orgs (plan §14, the GM view; ORG-SPEC §6.1): every organization as the GM sees it, one opened on its page with the packs' GM
// tabs, and who may do what there. Its body is `frontend/gm/orgs.tsx`, which reaches the orgs pack's page (a kept section reaches the
// packs only through the frontend); it reads the organizations whole, with the roster, kinds and places their GM tabs pick from.

import { GmOrgs } from "../../../frontend/gm/orgs";
import { GM_ROSTER } from "../../../shared/gm-parts";
import type { GmPageSection } from "./section";

export const section: GmPageSection = {
  id: "orgs",
  title: "Orgs",
  order: 30,
  parts: ["orgs", GM_ROSTER, "kinds", "places"],
  component: GmOrgs,
};
