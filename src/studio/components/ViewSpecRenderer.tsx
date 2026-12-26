// UX-SPEC §4. Validate once per immutable document / viewer, before mounting
// any nested components. Adjacent clocks share a single scroll and snap track.
import { useEffect, useMemo, useState } from "preact/hooks";
import { validateViewSpec, type ViewSpecV2Document, type MountScope, type ViewNode } from "../../blueprints/viewspec";
import { Accordion, BadgeStrip, BoardView, MatrixGrid, Callout, EmptyNotice, EntityLink, KeyValueList, LedgerTable, MetricRow, ProgressBar } from "./core-primitives";
import { ActionButton, ComparisonSplit, TimelineList, VerbForm, View, type ViewHost } from "./interactive-primitives";
import { Constellation, CycleDial, FolioCard, ParcelMap } from "./expressive-primitives";

import { WorkspaceShell, PortfolioHeader, CardGrid, TabGroup, ToolbarActions, RowActions,
  ClockAndTrackGrid, TransferAndSlotBoard, ThreadedChannelDeck } from "./WorkspaceShell";
import { MapCanvas } from "../maps/MapCanvas";
import { GraphCanvas } from "../graphs/GraphCanvas";
import { EntityQuickInspector } from "./EntityQuickInspector";
import { useWorkspace, type WorkspacePage } from "./workspace";
import styles from "./workspace-studio.css" with { type: "text" };

function primitive(node: ViewNode) {
  switch (node.type) {
    case "WorkspaceShell": return <WorkspaceShell nodes={node.children}>{node.title && <h3>{node.title}</h3>}</WorkspaceShell>;
    case "PortfolioHeader": return <PortfolioHeader node={node}/>;
    case "ToolbarActions": return <ToolbarActions actions={node.actions}/>;
    case "RowActions": return <RowActions actions={node.actions}/>;
    case "CardGrid": return <CardGrid node={node}/>;
    case "TabGroup": return <TabGroup node={node}/>;
    case "TransferAndSlotBoard": return <TransferAndSlotBoard node={node}/>;
    case "ClockAndTrackGrid": return <ClockAndTrackGrid node={node}/>;
    case "ThreadedChannelDeck": return <ThreadedChannelDeck node={node}/>;
    case "MapCanvas": return <MapCanvas node={node}/>;
    case "GraphCanvas": return <GraphCanvas node={node}/>;
    case "MatrixGrid": return <MatrixGrid node={node} />;
    case "BoardView": return <BoardView node={node} />;
    case "MetricRow": return <MetricRow node={node} />;
    case "ProgressBar": return <ProgressBar node={node} />;
    case "LedgerTable": return <LedgerTable node={node} />;
    case "KeyValueList": return <KeyValueList node={node} />;
    case "BadgeStrip": return <BadgeStrip node={node} />;
    case "Callout": return <Callout node={node} />;
    case "Accordion": return <Accordion node={node} />;
    case "ActionButton": return <ActionButton node={node} />;
    case "VerbForm": return <VerbForm node={node} />;
    case "ComparisonSplit": return <ComparisonSplit node={node} />;
    case "TimelineList": return <TimelineList node={node} />;
    case "EntityLink": return <EntityLink node={node} />;
    case "EmptyNotice": return <EmptyNotice node={node} />;
    case "Constellation": return <Constellation node={node} />;
    case "ParcelMap": return <ParcelMap node={node} />;
    case "CycleDial": return <CycleDial node={node} />;
    case "FolioCard": return <FolioCard node={node} />;
    default: return node satisfies never;
  }
}

function render(nodes: ViewNode[]) {
  const children = [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.type !== "CycleDial") children.push(primitive(n));
    else {
      const clocks = [primitive(n)];
      while (nodes[i + 1]?.type === "CycleDial") clocks.push(primitive(nodes[++i]));
      children.push(<div class="clocks">{clocks}</div>);
    }
  }
  return children;
}

function useMedia(query: string) {
  const [matches, set] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => set(media.matches);
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

export function ViewSpecRenderer(props: {
  document: unknown; host: ViewHost; scope?: MountScope; compact?:boolean;
} & Omit<WorkspacePage,"spec">) {
  const { document,host,scope,compact }=props;
  const small=useMedia("(max-width: 767px)");
  const large=useMedia("(min-width: 1024px) and (pointer: fine)");
  const input=useMemo<WorkspacePage>(()=>{
    if (document && typeof document==="object" && "spec" in document) return document as WorkspacePage;
    const {document:spec,host,scope,compact,...page}=props;
    return {...page,spec:spec as ViewSpecV2Document};
  },[document,props.extensions,props.extensionFaults,props.asOfStateSeq,props.nextCursor,props.related,props.activePlaceId,props.selectedId,props.blueprintId,props.specId,props.entityId,props.items,props.realityId,props.offices,props.povEntityId,props.actingAsOfficeId,props.wholeWorld]);
  const view=useWorkspace(input,host,scope);
  const result=useMemo(()=>validateViewSpec(view.document,{...scope,povEntityId:view.host.povEntityId,
    audiences:host.veil==="down" ? ["pov_actor"] : scope?.audiences,runtimeBound:scope?.runtimeBound ?? true}),[view.document,scope,host.veil,view.host.povEntityId]);
  if (result.ok && !result.value.nodes.length || input.spec===null) return null;
  const workspace=result.ok && (result.value.workspace?.archetype ?? (result.value.nodes.some(n=>
    n.type==="MatrixGrid" || n.type==="BoardView" || n.type==="Constellation" && n.poolBar) ? "wide" : undefined));
  const shell=result.ok && result.value.hostSlot==="world.systems.workspace";
  return <View.Provider value={{host:view.host,render,mobile:compact || small,desktop:!compact && large,
    workspace:shell,composition:view.composition,readOnly:scope?.readOnly || scope?.readOnlyCompanion}}>
    <style>{styles}</style>
    {result.ok ? <>
      {view.header}
      <div class="view stack" data-workspace={workspace} data-compact={compact} hidden={!!view.tab}>
        {shell ? <WorkspaceShell page={view.page} change={view.switchScope} nodes={result.value.nodes}/> : render(result.value.nodes)}
      </div>
      {view.tab}{view.dialog}
      {view.entity && <EntityQuickInspector key={JSON.stringify([view.entity,host.worldId,host.branchId,host.seatId,host.veil,view.host.asOfStateSeq,view.host.realityId])} host={view.host} entityId={view.entity} close={()=>view.inspect("")}/>}
    </> : <Callout node={{type:"Callout",tone:"warn",title:"This view needs attention in Blueprint Forge",body:result.errors.join(" ")}}/>}
  </View.Provider>;
}
