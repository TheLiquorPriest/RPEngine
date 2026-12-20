// UX §4.3 & API §§3, 4, 7. Bind only visible, relevant panels at their current head.
import type { HostSlot, Action, Args, ViewNode } from "../../blueprints/viewspec";
import type { BoundView } from "../workshop/client";
import { ViewSpecRenderer, type ViewHost } from "../components";
import { usePages, PageButtons } from "../workshop/state";
import { enc, query, type Page, type Mutation } from "./client";
import { human, Status, useStage, useStageRead } from "./state";

type Result = Mutation & { wordedStep?: string; wordedPreview?: string; dryRun: boolean };
function parcelScale(nodes: ViewNode[], token: string): number | undefined {
  for (const node of nodes) {
    if (node.type === "ParcelMap" && node.tokens.some(t => t.id === token)) return node.gridMeta.scaleMeters;
    const nested = node.type === "Accordion" ? node.children : node.type === "ComparisonSplit" ? [...node.left, ...node.right] : [];
    if (nested.length) {
      const scale = parcelScale(nested, token);
      if (scale) return scale;
    }
  }
}

export function StagePanels({ slot, entityId, realityId }: { slot: HostSlot; entityId?: string; realityId?: string }) {
  const stage = useStage();
  const pages = usePages();
  const read = useStageRead<Page<BoundView & { specId?: string }>>(query("viewspecs/" + slot, { entityId, realityId, cursor: pages.cursor }));
  const page = read.data;
  if (!page) return <Status label="Blueprint panels" read={read} />;
  function host(view: BoundView, slice: Page<BoundView>): ViewHost {
    const revision = { expectedHeadSeq: slice.asOfTurnSeq, realityId: slice.realityId };
    const route = (action: Action) => "blueprints/" + enc(view.blueprintId) + "/verbs/" + enc(action.verb) + "/invoke";
    const input = (action: Action, args: Args, dryRun: boolean) => ({ args, ...revision, audience: action.audience, dryRun });
    return {
      showReceipt: receipt => stage.show(receipt),
      async preview(action, args, signal) {
        const result = await stage.client.write<Result>(stage.path(route(action)), input(action, args, true), signal);
        if (!result.dryRun || !result.wordedPreview) throw Error("Preview unavailable");
        return human(result.wordedPreview, "Review this preview in Blueprint Forge.");
      },
      async commit(action, args) {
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
      openEntity: id => stage.go("conservation", id),
      openReceipt: id => stage.go("epistemics", id),
      illustration: id => <img src={stage.media(id)} alt="" loading="lazy" />,
      page: cursor => pages.move(cursor),
      moveToken(id, placeId, x, y) {
        const scale = parcelScale(view.viewSpec.nodes, id);
        if (!scale) throw Error("This token has no map.");
        void stage.save("entities/" + enc(id) + "/pose", { ...revision,
          pose: { realityId: slice.realityId, placeId, posM: { x: x * scale, y: y * scale, z: 0 } } }, "Token moved", "PUT");
      },
    };
  }
  return <>{page.items.map((view,i) => <ViewSpecRenderer key={JSON.stringify([view.blueprintId,view.specId ?? i,page.asOfTurnSeq])} document={view.viewSpec}
    host={host(view, page)} scope={{ hostSlot: slot, audiences: slot === "gm.desk.panel" ?
      ["gm_steward", "author_horizon"] : ["pov_actor", "gm_steward", "author_horizon"] }} />)}
    <PageButtons {...pages} next={page.nextCursor} /></>;
}
