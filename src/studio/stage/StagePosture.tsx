// UX §§3.2–3.5, 6 and 11. Keep the branch receipt owner mounted across
// sub-navigation. Only the selected view issues reads or owns local inputs.
import { useLayoutEffect, useRef } from "preact/hooks";
import { CampfireStage } from "./CampfireStage";
import { FloorPlanMapEditor } from "./FloorPlanMapEditor";
import { ConservationExplorer } from "./ConservationExplorer";
import { EpistemicInspector } from "./EpistemicInspector";
import { LivingMindSheet } from "./LivingMindSheet";
import { Story, GmDesk } from "./GmDeskAndStory";
import { Turns, Actors } from "./ForensicsAndActors";
import { StageScope } from "./state";
import "./stage.css";
import type { StagePostureProps, StageRoute } from "./client";

const routes = {
  campfire: ["Campfire", CampfireStage], map: ["Map", FloorPlanMapEditor],
  conservation: ["Conservation", ConservationExplorer], epistemics: ["Epistemics", EpistemicInspector],
  cast: ["Cast", LivingMindSheet], story: ["Story", Story], gm: ["GM Desk", GmDesk],
  turns: ["Turns", Turns], actors: ["Actors", Actors],
} as const;

export function StagePosture(props: StagePostureProps) {
  const { worldId, branchId, subRoute, onNavigate } = props;
  const active = subRoute === "quests" ? "story" : subRoute && Object.hasOwn(routes, subRoute) ?
    subRoute as keyof typeof routes : "campfire";
  const Body = routes[active][1];
  const tabs = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const strip = tabs.current;
    const tab = strip?.querySelector<HTMLElement>("[aria-current]");
    if (!strip || !tab || strip.clientWidth === strip.scrollWidth) return;
    // Move only the local rail. Scrolling the page steals the shell's reading position.
    const offset = tab.getBoundingClientRect().left - strip.getBoundingClientRect().left;
    strip.scrollLeft += offset - (strip.clientWidth - tab.offsetWidth) / 2;
  }, [active]);
  return <div class="st-stage stack">
    <nav ref={tabs} class="st-nav" aria-label="Stage">
      {Object.entries(routes).map(([route,[label]]) => <button key={route}
        aria-current={active === route ? "page" : undefined} onClick={() => onNavigate(route as StageRoute)}>{label}</button>)}
    </nav>
    <StageScope key={JSON.stringify([worldId, branchId])} props={props}>
      <Body key={subRoute === "map" ? props.focusId : subRoute} />
    </StageScope>
  </div>;
}
