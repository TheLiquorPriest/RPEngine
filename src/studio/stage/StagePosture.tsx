// UX §§3.2–3.5, 6 and 11. Keep the branch receipt owner mounted across
// sub-navigation. Only the selected view issues reads or owns local inputs.
import { useLayoutEffect, useRef } from "preact/hooks";
import { LiveBoardCanvas } from "./live/LiveBoardCanvas";
import { FloorPlanMapEditor } from "./FloorPlanMapEditor";
import { ConservationExplorer } from "./ConservationExplorer";
import { EpistemicInspector } from "./EpistemicInspector";
import { LivingMindSheet } from "./LivingMindSheet";
import { Story, GmDesk } from "./GmDeskAndStory";
import { Turns, Actors } from "./ForensicsAndActors";
import { StageScope, useStageRead } from "./state";
import "./stage.css";
import type { StagePostureProps } from "./client";

const routes = {
  live: ["Live", LiveBoardCanvas], map: ["Atlas & Maps", FloorPlanMapEditor],
  belongings:["Belongings",ConservationExplorer], epistemics: ["Epistemics", EpistemicInspector],
  cast: ["Cast", LivingMindSheet], story: ["Story", Story], gm: ["GM Desk & Triage", GmDesk],
  turns: ["Turn Forensics", Turns], actors: ["Standing Sessions", Actors],
} as const;

export function StagePosture(props: StagePostureProps) {
  const { worldId, branchId, subRoute, onNavigate } = props;
  const aliases: Record<string, keyof typeof routes> = {
    campfire: "live", forensics: "turns", standing: "actors", sessions: "actors", desk: "gm", conservation: "belongings", quests: "story", atlas: "map",
  };
  const [slug, ref] = (subRoute ?? "live").split("/");
  const requested = Object.hasOwn(routes, slug) ? slug as keyof typeof routes :
    Object.hasOwn(aliases, slug) ? aliases[slug] : "live";
  const focusId = props.focusId ?? ref;
  const world = ["map", "belongings", "cast", "story"].includes(requested);
  const veilOpen=props.principalKind==="seat_player" ? false : props.veilOpen ?? true;
  const active = !world && !veilOpen ? "live" : requested;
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
  if (!world && props.principalKind === "seat_player") return null;
  return <div class={"st-stage stack" + (active === "live" ? " st-operations" : "")}>
    <StageScope key={JSON.stringify([worldId,branchId,veilOpen,props.seatId,props.principalKind,props.readOnly,props.asOfTurnSeq])} props={{...props,veilOpen,focusId,subRoute:world ? slug : active}}>
      {!world && veilOpen && <nav ref={tabs} class="st-nav" aria-label="Stage">
        {(["live","turns","actors","gm"] as const).map(route => <button key={route}
          aria-current={(active === "epistemics" ? "turns" : active) === route ? "page" : undefined}
          onClick={() => onNavigate(route)}>{routes[route][0]}{route === "gm" && <ReviewCount />}</button>)}
      </nav>}
      <Body key={active === "map" || active === "story" ? JSON.stringify([active,focusId]) : active} />
    </StageScope>
  </div>;
}

function ReviewCount() {
  const count = useStageRead<{totalCount:number}>("decisions?limit=1");
  return <span class="pill">Review Later ({count.data?.totalCount ?? (count.error ? "unavailable" : "…")})</span>;
}
