// UX §4.3 & API §§3, 4, 7. Bind only visible, relevant panels at their current head.
import { useMemo, useState } from "preact/hooks";
import type { HostSlot, Action, Args, ViewNode } from "../../blueprints/viewspec";
import type { BoundView } from "../workshop/client";
import { ViewSpecRenderer, type ViewHost, type WorkspacePage } from "../components";
import { usePages, PageButtons } from "../workshop/state";
import { enc, query, type Page, type Mutation } from "./client";
import { human, title, Status, useStage, useStageRead } from "./state";

type Result = Mutation & { wordedStep?: string; wordedPreview?: string; dryRun: boolean };
export function parcelScale(nodes: ViewNode[], token: string): number | undefined {
  for (const node of nodes) {
    if (node.type === "ParcelMap" && node.tokens.some(t => t.id === token)) return node.gridMeta.scaleMeters;
    const nested = node.type === "Accordion" ? node.children : node.type === "ComparisonSplit" ? [...node.left, ...node.right] : [];
    if (nested.length) {
      const scale = parcelScale(nested, token);
      if (scale) return scale;
    }
  }
}

export function stageHost(stage: ReturnType<typeof useStage>, view: {blueprintId:string;viewSpec:NonNullable<WorkspacePage["spec"]>}, slice: Pick<Page<BoundView>,"asOfStateSeq"|"realityId">, move: (cursor: string) => void, readOnly = !stage.veilOpen || !!stage.readOnly, entityId?:string): ViewHost {
  const viewer = stage.veilOpen ? undefined : stage.seatId;
  const revision = { expectedHeadSeq: slice.asOfStateSeq, realityId: slice.realityId };
  const route = (action: Action) => "blueprints/" + enc(view.blueprintId) + "/verbs/" + enc(action.verb) + "/invoke";
  const input = (action: Action, args: Args, dryRun: boolean) => ({ args, ...revision, audience: action.audience, dryRun });
  return {
    worldId: stage.worldId, branchId: stage.branchId, asOfStateSeq: slice.asOfStateSeq, realityId: slice.realityId,
    seatId: stage.seatId, veil: stage.veilOpen ? "open" : "down",
    get: (suffix,signal) => stage.client.get(stage.path(panelPath(suffix,entityId).replace(/^\//,"")),signal,viewer),
    pickEntities: (field,q,cursor,signal,asOfStateSeq) => stage.client.get(stage.path(query("entities/picker", {
      kinds: field.entityKinds?.join(","), blueprintTable: field.blueprintTable, q, cursor, limit:25,
      asOfStateSeq: asOfStateSeq ?? slice.asOfStateSeq, realityId: slice.realityId,
    })),signal,viewer),
    forBlueprint: blueprintId => stageHost(stage,{...view,blueprintId},slice,move,readOnly,entityId),
    refresh: stage.refresh, retryExtension: stage.refresh,
    showReceipt: receipt => stage.show(receipt),
    async preview(action, args, signal) {
      const result = await stage.client.write<Result>(stage.path(route(action)), input(action, args, true), signal);
      if (!result.dryRun || !result.wordedPreview) throw Error("Preview unavailable");
      return human(result.wordedPreview, "Review this preview in Blueprint Forge.");
    },
    async commit(action, args) {
      if (readOnly) throw Error("This view is read-only.");
      const result = await stage.save<Result>(route(action), input(action, args, false), "Rule applied", "POST", { quiet: true });
      if (!result) throw Error("Rule not applied");
      const summary = human(result.wordedStep ?? result.wordedSummary, "Rule applied");
      const id = result.receiptId;
      if (result.dryRun) return {
        summary: human(result.wordedPreview, "Inspection complete"), undoLabel: "Dismiss",
        undo: async () => { stage.show(undefined); },
      };
      if (!id) {
        stage.show({ summary: human(result.wordedPreview, "No change receipt returned") });
        throw Error("No change receipt");
      }
      return { summary, undo: async () => { await stage.undo(id, false, slice.realityId); } };
    },
    openEntity: id => stage.go("belongings", id),
    openReceipt: id => stage.go("epistemics", id),
    illustration: id => <img src={stage.media(id)} alt="" loading="lazy" />,
    page: cursor => move(cursor),
    async moveToken(id, placeId, x, y) {
      if (readOnly) throw Error("This map is read-only.");
      const scale = parcelScale(view.viewSpec.nodes, id);
      if (!scale) throw Error("This token has no map.");
      const result = await stage.save("entities/" + enc(id) + "/pose", { ...revision,
        pose: { realityId: slice.realityId, placeId, posM: { x: x * scale, y: y * scale, z: 0 } } }, "Token moved", "PUT");
      if (!result) throw Error("Couldn’t move this token.");
    },
  };
}

export function panelPath(suffix:string,entityId?:string) {
  if (!entityId || !suffix.startsWith("/viewspecs/")) return suffix;
  const [path,search]=suffix.split("?");
  const params=new URLSearchParams(search);
  if (!params.has("entityId")) params.set("entityId",entityId);
  return path+"?"+params;
}
export type Panel = BoundView & Omit<WorkspacePage,"spec"> & { specId?: string; entityId?: string; title?:string };
// Keep renderer input stable when a map gains focus or a receipt opens.
// Page changes inside a Blueprint belong to that panel alone.
export function usePanels(items?:readonly Panel[]) {
  return useMemo(() => items?.map(view => {
    const specId = view.specId ?? view.viewSpec.specId;
    return {...view, specId, viewSpec: specId && !view.viewSpec.specId ? {...view.viewSpec,specId} : view.viewSpec};
  }) ?? [], [items]);
}
export function StagePanels({ slot, entityId, realityId }: { slot: HostSlot; entityId?: string; realityId?: string }) {
  const stage = useStage();
  const pages = usePages();
  const read = useStageRead<Page<Panel>>(query("viewspecs/" + slot, { entityId, realityId, cursor: pages.cursor }));
  const page = read.data;
  const views = usePanels(page?.items);
  const [hidden, hide] = useState(new Set<string>());
  if (!page) return <Status label="Blueprint panels" read={read} />;
  const readOnly = !stage.veilOpen || !!stage.readOnly;
  const key = (v:Panel, index:number) => v.blueprintId + ":" + (v.specId ?? index);
  const label = (v:Panel) => human(v.title ?? v.viewSpec.title, title(v.blueprintId));
  const atlas = slot === "world.atlas.lens";
  return <>
    {atlas && !!views.length && <nav class="row" aria-label="Map overlays">
      {views.map((v,i) => <button key={key(v,i)} aria-pressed={!hidden.has(key(v,i))} onClick={() => {
        const next = new Set(hidden);
        if (!next.delete(key(v,i))) next.add(key(v,i));
        hide(next);
      }}>{label(v)}</button>)}
    </nav>}
    {views.map((view,i) => !hidden.has(key(view,i)) && <section class="stack" key={JSON.stringify([key(view,i),page.asOfStateSeq,entityId])}>
    {atlas && <h3>{label(view)}</h3>}
    <ViewSpecRenderer document={view.viewSpec} {...{specId:view.specId,entityId:view.entityId ?? entityId}} blueprintId={view.blueprintId}
    extensions={view.extensions} extensionFaults={view.extensionFaults} items={view.items} nextCursor={view.nextCursor}
    asOfStateSeq={view.asOfStateSeq ?? page.asOfStateSeq} realityId={view.realityId ?? page.realityId}
    host={stageHost(stage, view, page, pages.move, readOnly,view.entityId ?? entityId)} scope={{ hostSlot: slot, readOnly, audiences: !stage.veilOpen ?
      ["pov_actor"] : slot === "gm.desk.panel" ? ["gm_steward", "author_horizon"] : ["pov_actor", "gm_steward", "author_horizon"] }} /></section>)}
    <PageButtons {...pages} next={page.nextCursor} /></>;
}
