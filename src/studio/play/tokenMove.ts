// UX §4 and API §§3, 7. Parcel coordinates are grid units. Pose and Undo
// belong to the reality and the revision that supplied the visible token.
import type { ViewNode } from "../../blueprints/viewspec";
import type { Receipt } from "../components";
import type { ChangeReceipt } from "../workshop/client";
import type { PlayClient } from "./client";

function meters(nodes: ViewNode[], token: string): number | undefined {
  for (const node of nodes) {
    if (node.type === "ParcelMap" && node.tokens.some(t => t.id === token)) return node.gridMeta.scaleMeters;
    const scale = node.type === "Accordion" ? meters(node.children, token) :
      node.type === "ComparisonSplit" ? meters(node.left, token) ?? meters(node.right, token) : undefined;
    if (scale) return scale;
  }
}

export function tokenMove(write: PlayClient["write"], base: string, expectedHeadSeq: number,
  realityId: string | undefined, nodes: ViewNode[], allowed: boolean, refresh: () => void,
  showReceipt?: (receipt: Receipt) => void) {
  return async (token: string, placeId: string, x: number, y: number) => {
    if (!allowed) throw Error("This view is read-only.");
    const scale = meters(nodes, token);
    if (!scale || !realityId) throw Error("The map has changed. Refresh before moving this person.");
    const pose = { placeId, realityId, posM: { x: x * scale, y: y * scale, z: 0 } };
    const result = await write<ChangeReceipt>(base + "/entities/" + encodeURIComponent(token) + "/pose",
      { expectedHeadSeq, realityId, pose }, undefined, "PUT");
    refresh();
    if (!result.receiptId) throw Error("The move has no change receipt.");
    const receipt = { summary: "Token moved", async undo() {
      await write(base + "/receipts/" + encodeURIComponent(result.receiptId) + "/undo",
        { expectedHeadSeq: result.headSeq, realityId });
      refresh();
    } };
    if (showReceipt) showReceipt(receipt);
    else return receipt;
  };
}
