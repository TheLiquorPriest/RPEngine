// GM → Routines (plan §14, the GM view; DESIGN §8): everyone's routine in this chat and the controls that change it. The body is
// `frontend/gm/routines.tsx`, which reads castlife's builders; a file here may not import a pack, so this only declares the section.

import { GM_ROSTER } from "../../../shared/gm-parts";
import { RoutinesSection } from "../../../frontend/gm/routines";
import type { GmPageSection, GmSectionView } from "./section";

function Routines(props: GmSectionView) {
  return <RoutinesSection chat={props.chat} editor={props.editor} id={props.id} open={props.open} />;
}

export const section: GmPageSection = {
  id: "routines",
  title: "Routines",
  order: 50,
  parts: [GM_ROSTER, "places", "routineRoles"],
  component: Routines,
};
