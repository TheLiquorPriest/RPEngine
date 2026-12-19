// The World page's reads, kept on RPE's typed routes (plan §14; PlanChatUI-P6, -P4 item 4): one part of the GM view at the chat's
// head (`lre.gm.part`), and a person's usual day as the player character may know it or as the GM sees it, with whose routines this
// chat changed (`lre.routine`). The legacy `lre.gm` whole-view 16-route fan-out is retired: each tab fetches only its active parts.

import type { RequestBody } from "../../../frontend/registry";
import { rosterEntity } from "../../../shared/gm-parts";
import type { GmRosterEntry } from "../../../shared/state-view";
import type { ResultBodies } from "../../../shared/protocol";
import type { CallContext, CallFile, ServedBody } from "../client";
import { realityOf, Refusal } from "../client";

type Of<T extends RequestBody["type"]> = Extract<RequestBody, { type: T }>;

async function part(ctx: CallContext, request: Of<"lre.gm.part">): Promise<ResultBodies["lre.gm.part"]> {
  const query = {
    ...(request.id !== undefined ? { id: request.id } : {}),
    ...(request.ids !== undefined ? { ids: request.ids.join(",") } : {}),
    ...(request.kind !== undefined ? { kind: request.kind } : {}),
    ...(request.limit !== undefined ? { limit: String(request.limit) } : {}),
    ...(request.after !== undefined ? { after: request.after } : {}),
    ...(request.includeGone !== undefined ? { includeGone: String(request.includeGone) } : {}),
    ...(request.q ? { q: request.q } : {}),
    ...(request.since !== undefined ? { since: request.since } : {}),
    ...(request.bytes === true ? { bytes: "true" } : {}),
    ...realityOf(ctx),
  };
  const reply = await ctx.client.call("GET /api/v1/chats/:chat/gm/parts/:part", { chat: request.chatId, part: request.part }, { query });
  if (request.part === "entities" && request.limit !== undefined) {
    const page = reply as unknown as { part: "entities"; key: string; id: null; value: GmRosterEntry[]; next: string | null };
    return { ...page, value: page.value.map(rosterEntity) };
  }
  return reply as unknown as ResultBodies["lre.gm.part"];
}

async function routine(ctx: CallContext, request: Of<"lre.routine">): Promise<ResultBodies["lre.routine"]> {
  const chat = request.chatId;
  if (request.op === "changed") return (await ctx.client.call("GET /api/v1/chats/:chat/routines/changed", { chat }, { query: realityOf(ctx) })) as unknown as ResultBodies["lre.routine"];
  const query = { view: request.view, ...(request.day !== undefined ? { day: String(request.day) } : {}), ...realityOf(ctx) };
  return (await ctx.client.call("GET /api/v1/chats/:chat/people/:entity/day", { chat, entity: request.entity }, { query })) as unknown as ResultBodies["lre.routine"];
}

export const calls: CallFile = {
  name: "gm",
  takes: (request) => request.type === "lre.gm.part" || request.type === "lre.gm" || request.type === "lre.routine",
  async serve(request, ctx): Promise<ServedBody> {
    switch (request.type) {
      case "lre.gm.part":
        return await part(ctx, request);
      case "lre.gm":
        throw new Refusal("bad_request", "Fetch only the active tab's GM part with lre.gm.part; the whole-view fan-out is retired.");
      case "lre.routine":
        return await routine(ctx, request);
      default:
        throw new Refusal("internal", `The GM calls do not take ${request.type}.`);
    }
  },
};
