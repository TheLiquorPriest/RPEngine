// UX-SPEC §4. Validate once per immutable document / viewer, before mounting
// any nested components. Adjacent clocks share a single scroll and snap track.
import { useEffect, useMemo, useState } from "preact/hooks";
import { validateViewSpec, type MountScope, type ViewNode } from "../../blueprints/viewspec";
import { Accordion, BadgeStrip, BoardView, MatrixGrid, Callout, EmptyNotice, EntityLink, KeyValueList, LedgerTable, MetricRow, ProgressBar } from "./core-primitives";
import { ActionButton, ComparisonSplit, TimelineList, VerbForm, View, type ViewHost } from "./interactive-primitives";
import { Constellation, CycleDial, FolioCard, ParcelMap } from "./expressive-primitives";

function primitive(node: ViewNode) {
  switch (node.type) {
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

export function ViewSpecRenderer({ document, host, scope }: { document: unknown; host: ViewHost; scope?: MountScope }) {
  const mobile = useMedia("(max-width: 767px)");
  const desktop = useMedia("(min-width: 1024px)");
  const result = useMemo(() => validateViewSpec(document, scope), [document, scope]);
  if (result.ok && !result.value.nodes.length) return null;
  // A graph's own pool meter must not select the old two-column progress layout.
  const workspace=result.ok && (result.value.workspace || result.value.nodes.some(n=>
    n.type==="MatrixGrid" || n.type==="BoardView" || n.type==="Constellation" && n.poolBar));
  return <View.Provider value={{ host, render, mobile, desktop, readOnly:scope?.readOnly || scope?.readOnlyCompanion }}>
    {result.ok ? <div class="view stack" style={workspace ? {gridTemplateColumns:"minmax(0, 1fr)"} : undefined}>{render(result.value.nodes)}</div> :
      <Callout node={{ type: "Callout", tone: "warn", title: "This view needs attention in Blueprint Forge", body: result.errors.join(" ") }} />}
  </View.Provider>;
}
