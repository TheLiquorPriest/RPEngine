// UX §§3.4, 7–8 and API §1.4. The shell owns route history and the
// authenticated viewer. Mount just the selected workspace on an open veil.
import type { ComponentChildren } from "preact";
import { useMemo, useState } from "preact/hooks";
import { WithReader, ReceiptInspector, type Reader, branchPath, enc, home, type StudioScope } from "../wiki/reader";
import { PromptStudioSection, createSystemClient } from "../system";
import { useRead, type SectionProps } from "../system/controls";
import { StoryCraft } from "./StoryCraft";
import { DisplayStyles } from "./DisplayStyles";
import { GuidanceWorkflowsPane } from "./company/GuidanceWorkflowsPane";
import { ContextWindowsCurator } from "./company/ContextWindowsCurator";
import { WorkspaceFilesPane } from "./company/WorkspaceFilesPane";
import { Gallery } from "./Gallery";
import { FullCast } from "./FullCast";
import { ReadStatus } from "./state";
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
  active?: boolean;
  entityCount?: number;
  modePreset?: string;
  focusId?: string;
  forgeSlot?: ComponentChildren;
}
const tabs = {
  craft: "Story Craft & Pact", directing: "Directing & Display", guidance: "Company & Guidance",
  blueprints: "Blueprint Forge", import: "Import & Epoch Forge", media: "Assets & Media",
};
type Tab = keyof typeof tabs;
const aliases = new Map<string,Tab>([
  ["story-craft","craft"], ["intake","import"], ["drafting","import"], ["prompts","directing"], ["macros","directing"],
  ["company","guidance"], ["rules","blueprints"], ["tree","import"], ["epoch","import"], ["rehearsal","import"],
]);
const stations = { intake: "Import World", epoch: "Epoch History", rehearsal: "Rehearsal Stage",
  tree: "Story Tree", crystallize: "Crystallize Full Cast ($)" };
export type Workspace = WorkshopPostureProps & SectionProps & { reader: Reader; story: NonNullable<SectionProps["story"]> };
function ImportForge(p: Workspace) {
  const part = p.subRoute && Object.hasOwn(stations,p.subRoute) ? p.subRoute :
    p.focusId === "crystallize" ? "crystallize" : "intake";
  return <div class="stack">
    <nav aria-label="Import and history" class="row">
      {Object.entries(stations).map(([id,name]) => <button aria-pressed={part === id} key={id}
        onClick={() => p.onNavigate(home(p) + "/workshop/" + (id === "crystallize" ? "import/crystallize" : id === "intake" ? "import" : id))}>{name}</button>)}
    </nav>
    {part === "intake" && <IngestionDraftingTable {...p} />}
    {part === "tree" && <StoryTree {...p} />}
    {part === "epoch" && <EpochForgePanel {...p} />}
    {part === "rehearsal" && <ShowerRehearsalStage {...p} />}
    {part === "crystallize" && <FullCast client={p.client} story={p.story} />}
  </div>;
}

function Guidance(p: Workspace) {
  const pillars={workflows:"Guidance & Workflows",windows:"Context Windows",workspace:"Workspace Files"};
  const active=p.focusId==="windows" || p.focusId==="workspace" ? p.focusId : "workflows";
  return <section class="stack company-workspace">
    <nav class="row" aria-label="Company and guidance">{Object.entries(pillars).map(([key,name]) =>
      <button key={key} aria-pressed={key===active}
        onClick={()=>p.onNavigate(home(p)+"/workshop/guidance/"+key)}>{name}</button>)}</nav>
    {active==="windows" ? <ContextWindowsCurator {...p}/> :
      active==="workspace" ? <WorkspaceFilesPane {...p}/> : <GuidanceWorkflowsPane {...p}/>}
  </section>;
}

function Directing(p: Workspace) {
  const panels = { notes: "Director’s Notes", styles: "Display Styles", prompt: "Prompt Studio", macros: "Uniform Macro Lab" };
  const selected = p.subRoute === "macros" ? "macros" : p.focusId;
  const active = selected && Object.hasOwn(panels,selected) ? selected : "notes";
  return <div class="stack">
    <nav class="row" aria-label="Directing and display">{Object.entries(panels).map(([key,name]) =>
      <button key={key} aria-pressed={key === active}
        onClick={() => p.onNavigate(home(p) + "/workshop/directing/" + key)}>{name}</button>)}</nav>
    {active === "notes" && <PromptStudioSection {...p} scope={p} directing />}
    {active === "styles" && <DisplayStyles {...p} />}
    {active === "prompt" && <PromptStudioSection {...p} />}
    {active === "macros" && <MacroField {...p} />}
  </div>;
}
function Blueprints(p: WorkshopPostureProps & { reader: Reader }) {
  const [receipt, inspect] = useState<string>();
  const client = useMemo(() => createHttpWorkshopClient("", p.worldId, p.branchId), [p.worldId, p.branchId]);
  const [position, report] = useState("");
  const host = useMemo<ForgeHost>(() => ({
    worldId: p.worldId, branchId: p.branchId, veil: p.veilOpen ? "open" : "down",
    openBlueprint: id => p.onNavigate(home(p) + "/workshop/blueprints/" + enc(id)),
    openEntity: id => p.onNavigate(home(p) + "/world/cast/" + enc(id)),
    openReceipt: inspect,
    illustration: id => <img alt="Illustration" src={"/api/v1" + branchPath(p) + "/media/" + enc(id) + "?thumbnail=true"} />,
    moveToken: (_token, _parcel, x, y) => report("Preview position · " + x + " × " + y),
    page: client.getViewSpecs,
    describeChange: (rule, text) => client.draftChange(rule, text),
  }), [client, p.onNavigate, p.veilOpen]);
  return <>
    {position && <p role="status">{position}</p>}
    {receipt && <ReceiptInspector id={receipt} base={branchPath(p)} lens={p.reader.lens(true)} close={() => inspect(undefined)} />}
    <WorkshopBlueprintForge client={client} host={host} initialBlueprintId={p.focusId} />
  </>;
}
function Authoring(p: WorkshopPostureProps & { reader: Reader }) {
  const client = useMemo(() => createSystemClient(), [p.reader]);
  const story = useMemo(() => ({ worldId:p.worldId, branchId:p.branchId }), [p.worldId,p.branchId]);
  const scope = { ...p, client, story };
  const route = p.subRoute ?? "";
  const explicit = Object.hasOwn(tabs,route) ? route as Tab : aliases.get(route);
  const count = p.entityCount;
  const forge = p.modePreset === "world_forge" || p.modePreset === "workshop";
  return (forge && count == null || !p.modePreset && !count) ? <DetectEmpty {...scope} explicit={explicit} /> :
    <Tabs {...scope} explicit={explicit} promote={forge && count === 0} />;
}

function DetectEmpty(p: Workspace & { explicit?: Tab }) {
  const read = useRead(async signal => {
    const empty = p.entityCount === 0 || !(await p.client.get<{items:unknown[]}>(branchPath(p) + "/entities?limit=1",signal)).items.length;
    if (!empty) return false;
    const mode = p.modePreset ?? (await p.client.get<{defaultPostureMode:string}>("/worlds/" + enc(p.worldId),signal)).defaultPostureMode;
    return mode === "world_forge" || mode === "workshop";
  },[p.client,p.worldId,p.branchId,p.modePreset,p.entityCount]);
  return <>
    {read.error && <ReadStatus {...read} label="World size" />}
    {p.explicit || read.data != null || read.error ? <Tabs {...p} promote={!!read.data} /> :
      <ReadStatus {...read} label="Workshop" />}
  </>;
}
function Tabs(p: Workspace & { explicit?: Tab; promote: boolean }) {
  const order = Object.keys(tabs) as Tab[];
  if (p.promote) order.unshift(...order.splice(order.indexOf("import"),1));
  const current = p.explicit ?? order[0];
  return <section class="stack workshop-posture">
    <nav class="row" aria-label="Workshop">{order.map(key =>
      <button key={key} aria-current={current === key ? "page" : undefined}
        onClick={() => p.onNavigate(home(p) + "/workshop/" + key)}>{tabs[key]}</button>)}</nav>
    <div class="sys workshop-tools" key={JSON.stringify([current,p.subRoute,p.focusId])}>
      <div class="sys-main stack">
        <h1>{tabs[current]}</h1>
        {current === "craft" && <StoryCraft {...p} />}
        {current === "directing" && <Directing {...p} />}
        {current === "guidance" && <Guidance {...p} />}
        {current === "blueprints" && (p.forgeSlot ?? <Blueprints {...p} />)}
        {current === "import" && <ImportForge {...p} />}
        {current === "media" && <Gallery {...p} />}
      </div>
    </div>
  </section>;
}
export function WorkshopPosture(p: WorkshopPostureProps) {
  if (!p.veilOpen || p.principalKind === "seat_player") return null;
  return <WithReader scope={p}>{reader => reader.open && <Authoring {...p} reader={reader} />}</WithReader>;
}
