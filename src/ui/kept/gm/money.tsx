// GM → Money (plan §14, the GM view; DESIGN §7, §25): whose money, and one party's money with the GM's controls. Its body is
// `frontend/gm/money.tsx`, which reaches the economy pack's hub (a kept section reaches the packs only through the frontend); it reads
// the roster to list the parties, with the kinds and places the hub's forms pick from, and each party's money by id.

import { GmMoney } from "../../../frontend/gm/money";
import { GM_ROSTER } from "../../../shared/gm-parts";
import type { GmPageSection } from "./section";

export const section: GmPageSection = {
  id: "money",
  title: "Money",
  order: 20,
  parts: [GM_ROSTER, "kinds", "places"],
  component: GmMoney,
};
