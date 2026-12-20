// UX §§3.4, 7–8 and API §1.4. The shell owns route history and the
// authenticated viewer. Mount just the selected workspace on an open veil.
import type { ComponentChildren } from "preact";
import { useMemo, useState } from "preact/hooks";
import { WithReader, ReceiptInspector, type Reader, branchPath, enc, home, type StudioScope } from "../wiki/reader";
import { MacroField } from "../macros/UniformMacroEditor";
import { WorkshopBlueprintForge } from "./WorkshopBlueprintForge";
import { createHttpWorkshopClient, type ForgeHost } from "./client";
import { IngestionDraftingTable } from "./IngestionDraftingTable";
import { StoryTree } from "./StoryTree";
import { EpochForgePanel } from "./EpochForgePanel";
import { ShowerRehearsalStage } from "./ShowerRehearsalStage";
import "./workshop-extra.css";

export interface WorkshopPostureProps extends StudioScope {
  subRoute?: string;
  focusId?: string;
  forgeSlot?: ComponentChildren;
}
const tabs = {
  intake: "Drafting & Intake", tree: "Story Tree", blueprints: "Blueprints", epoch: "Epoch Forge",
  rehearsal: "Rehearsals", macros: "Macro Lab",
};
function Blueprints(p: WorkshopPostureProps & { reader: Reader }) {
  const [receipt, inspect] = useState<string>();
  const client = useMemo(() => createHttpWorkshopClient("", p.worldId, p.branchId), [p.worldId, p.branchId]);
  const [position, report] = useState("");
  const host = useMemo<ForgeHost>(() => ({
    openBlueprint: id => p.onNavigate(home(p) + "/workshop/blueprints/" + enc(id)),
    openEntity: id => p.onNavigate(home(p) + "/stage/cast/" + enc(id)),
    openReceipt: inspect,
    illustration: id => <img alt="Illustration" src={"/api/v1" + branchPath(p) + "/media/" + enc(id) + "?thumbnail=true"} />,
    moveToken: (_token, _parcel, x, y) => report("Preview position · " + x + " × " + y),
    page: client.getViewSpecs,
    describeChange: (rule, text) => client.draftChange(rule, text),
  }), [client, p.onNavigate]);
  return <>
    {position && <p role="status">{position}</p>}
    {receipt && <ReceiptInspector id={receipt} base={branchPath(p)} lens={p.reader.lens(true)} close={() => inspect(undefined)} />}
    <WorkshopBlueprintForge client={client} host={host} initialBlueprintId={p.focusId} />
  </>;
}
export function WorkshopPosture(p: WorkshopPostureProps) {
  const route = p.subRoute === "prompts" ? "macros" : p.subRoute === "rules" ? "blueprints" : p.subRoute;
  const current = route && Object.hasOwn(tabs, route) ? route : "intake";
  if (!p.veilOpen || p.principalKind === "seat_player") return null;
  return <WithReader scope={p}>{reader => reader.open && <section class="stack workshop-posture">
    <nav class="row" aria-label="Workshop">
      {Object.entries(tabs).map(([key, label]) => <button aria-current={current === key ? "page" : undefined}
        onClick={() => p.onNavigate(home(p) + "/workshop/" + (key === "macros" ? "prompts" : key))}>{label}</button>)}
    </nav>
    <div key={JSON.stringify([current, p.focusId])}>
      {current === "intake" && <IngestionDraftingTable {...p} />}
      {current === "tree" && <StoryTree {...p} />}
      {current === "blueprints" && (p.forgeSlot ?? <Blueprints {...p} reader={reader} />)}
      {current === "epoch" && <EpochForgePanel {...p} />}
      {current === "rehearsal" && <ShowerRehearsalStage {...p} />}
      {current === "macros" && <MacroField {...p} reader={reader} />}
    </div>
  </section>}</WithReader>;
}
