// CORE-LOGIC-SPEC §15.4, UX-SPEC §13.3. Canonical barrel indexing all 19 first-party
// ViewSpec v3 pack view suites across the 8 Showcase POV Workspaces.
import { validateDeclaration } from "../viewspec";
import type { FirstPartyBlueprintId } from "./index";
import { calendarViewsV3 } from "./calendar-culture/views-v3";
import { castlifeViewsV3 } from "./castlife/views-v3";
import { governanceGraphViewsV3 } from "./collectives-governance/views-graph";
import { governanceViewsV3 } from "./collectives-governance/views-v3";
import { combatViewsV3 } from "./combat/views-v3";
import { commsViewsV3 } from "./comms-media/views-v3";
import { d20ViewsV3 } from "./d20/views-v3";
import { economyViewsV3 } from "./economy-core/views-v3";
import { bankingViewsV3 } from "./economy-modern-banking/views-v3";
import { endeavorViewsV3 } from "./endeavors-crafting/views-v3";
import { healthViewsV3 } from "./health-vitality/views-v3";
import { investigationsMysteriesViewsV3 } from "./investigations-mysteries/views-v3";
import { oathsViewsV3 } from "./oaths-quests/views-v3";
import { outfitViewsV3 } from "./outfits-edc/views-v3";
import { propertiesStrongholdsViewsV3 } from "./properties-strongholds/views-v3";
import { sheetsViewsV3 } from "./sheets/views-v3";
import { socialReputationViewsV3 } from "./social-reputation/views-v3";
import { travelTacticsViewsV3 } from "./travel-tactics/views-v3";
import { vehicleViewsV3 } from "./vehicles/views-v3";
import { weatherViewsV3 } from "./weather/views-v3";
import type {
  MapOverlayProjection,
  ViewSpecV3Document,
  WorkspaceAppId,
} from "./views-v3-contract";

export const VIEWS_V3_BY_BLUEPRINT: Readonly<Record<FirstPartyBlueprintId, readonly ViewSpecV3Document[]>> = {
  "travel-tactics": travelTacticsViewsV3,
  "properties-strongholds": propertiesStrongholdsViewsV3,
  weather: weatherViewsV3,
  "economy-core": economyViewsV3,
  "economy-modern-banking": bankingViewsV3,
  vehicles: vehicleViewsV3,
  "outfits-edc": outfitViewsV3,
  "collectives-governance": [...governanceViewsV3, ...governanceGraphViewsV3],
  castlife: castlifeViewsV3,
  "social-reputation": socialReputationViewsV3,
  sheets: sheetsViewsV3,
  d20: d20ViewsV3,
  "health-vitality": healthViewsV3,
  combat: combatViewsV3,
  "endeavors-crafting": endeavorViewsV3,
  "comms-media": commsViewsV3,
  "investigations-mysteries": investigationsMysteriesViewsV3,
  "oaths-quests": oathsViewsV3,
  "calendar-culture": calendarViewsV3,
};

// Validate authored, readonly documents against the host grammar before
// including them in a bundle. Forge also checks the mounted verbs and peers.
export function packViews(id: FirstPartyBlueprintId) {
  return VIEWS_V3_BY_BLUEPRINT[id].map(view => validateDeclaration(view));
}

export const ALL_VIEWS_V3: readonly ViewSpecV3Document[] = Object.values(VIEWS_V3_BY_BLUEPRINT).flat();

const byApp = (appId: WorkspaceAppId): readonly ViewSpecV3Document[] =>
  ALL_VIEWS_V3.filter((doc) => doc.workspaceAppId === appId);

export const VIEWS_V3_BY_WORKSPACE_APP: Readonly<Record<WorkspaceAppId, readonly ViewSpecV3Document[]>> = {
  "atlas-maps": byApp("atlas-maps"),
  "finances-holdings": byApp("finances-holdings"),
  "fleet-transit": byApp("fleet-transit"),
  "belongings-wardrobe": byApp("belongings-wardrobe"),
  "orgs-governance-people": byApp("orgs-governance-people"),
  "character-vitality-endeavors": byApp("character-vitality-endeavors"),
  "comms-broadcasts": byApp("comms-broadcasts"),
  "caseboard-vows-calendar": byApp("caseboard-vows-calendar"),
};

export const ALL_MAP_OVERLAY_PROJECTIONS: readonly MapOverlayProjection[] = (() => {
  const seen = new Set<string>();
  const overlays: MapOverlayProjection[] = [];
  for (const doc of ALL_VIEWS_V3) {
    for (const overlay of doc.mapOverlayProjections ?? []) {
      const key = `${overlay.blueprintId}:${overlay.layerId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      overlays.push(overlay);
    }
  }
  return overlays;
})();
