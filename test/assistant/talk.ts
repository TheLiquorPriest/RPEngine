// What the turn lane offers a talk (a thread of the Assistant), for the tests of the Assistant's families: a talk of the bed's chat
// and a talk of no chat, and a tool of what was offered called by its name as RPH calls a host tool. Holds no tests. Every name is
// invented.

import type { ToolResult, UserSessionScope } from "../../src/shared/host-contracts";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { deskTool } from "../../src/turn/desk-effects";
import { HostToolsContract, type JsonObject, type JsonValue, type Scope } from "rp-harness/contracts";
import type { RunScope } from "../../src/shared/host-contracts";
import { TALK_SESSION } from "../../src/assistant";
import { CHAT, type TurnBed, USER } from "../turn/bed";

/** A talk of the bed's chat. */
export const TALK_OF_CHAT: Scope = { user: USER, chat: CHAT, session: `${TALK_SESSION}of-chat` };
/** A talk of no chat, kept at the user's level. */
export const TALK_OF_NONE: UserSessionScope = { user: USER, session: `${TALK_SESSION}of-none` };

/** What the lane offers `scope`, and a call of one of those tools by its name (undefined where it is not offered). */
export async function talkOffer(b: TurnBed, scope: RunScope): Promise<{ names: string[]; family(name: string): string | undefined; call(name: string, args?: JsonValue): Promise<ToolResult | undefined> }> {
  const tools = await b.turns.env.tools.all(scope);
  let sessionId: string | undefined;
  return {
    names: tools.map((t) => t.name),
    family: (name) => tools.find((t) => t.name === name)?.family,
    async call(name, args = {}) {
      const tool = tools.find((t) => t.name === name);
      if (tool && (deskTool(name) || ["run_stop", "run_pause", "run_say", "ask_answer", "owner_job_pause", "owner_job_answer", "owner_job_hold", "owner_job_release", "owner_job_word", "owner_job_cancel"].includes(name))) {
        if (scope.chat) await b.turns.place(scope.user, scope.chat);
        const { catalog, hostInstance } = b.composition.rph()!.daemon;
        sessionId ??= (await catalog.createSession({ kind: "assistant", scope: scope.chat ? { user: scope.user, chat: scope.chat } : { user: scope.user } })).id;
        const host = await hostInstance.get(HostToolsContract, {}, BACKGROUND_CONTEXT);
        try {
          const result = await host.invoke({ sessionId, conversationId: 1, actorId: "lead", callId: crypto.randomUUID(), tool: name, args: args as JsonObject }, BACKGROUND_CONTEXT);
          return { content: [...result.output ?? []], details: result.details, error: result.isError };
        } finally { host.release(); }
      }
      return await tool?.run(args, { scope, agent: { id: "assistant-1", definition: "assistant" }, run: "run-talk", callId: crypto.randomUUID(), signal: new AbortController().signal, onUpdate: () => undefined });
    },
  };
}

/** The data an answer carried, each part that is JSON, in order. */
export function dataOf(result: ToolResult | undefined): JsonValue[] {
  const kinds = (result?.details as { parts?: string[] } | undefined)?.parts ?? [];
  return (result?.content ?? []).flatMap((part, i) => (kinds[i] === "data" && part.type === "text" ? [JSON.parse(part.text) as JsonValue] : []));
}

/** The lines an answer said, in order. */
export function linesOf(result: ToolResult | undefined): string[] {
  const kinds = (result?.details as { parts?: string[] } | undefined)?.parts ?? [];
  return (result?.content ?? []).flatMap((part, i) => (kinds[i] === "line" && part.type === "text" ? [part.text] : []));
}
