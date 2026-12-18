// The Assistant's `chat_requests` family: what the player asks for beside his words, as the chat's page holds it: what waits for the next
// message listed, a composer control's ask (depth or swipe) held for the next message, one that waits withdrawn, and a press of a panel that a
// turn was told and did not carry out held again or dropped. The tools call the routes' own functions (`requestOps`, `src/turn/request-routes.ts`),
// so each does what the page does, in the words of the request answers in force for the chat, as the user's own act. A panel's own tap is held
// with `play_hold` of the player family. Words: `.tools/<tool>.md`, `.tools/chat_requests.md`, `.prompts/chat_requests-answers.md`.

import type { JsonValue } from "rp-harness/contracts";
import type { Reply } from "../../iface/kit";
import { oneOf, TEXT } from "../../iface/kit";
import { type RequestOps, requestOps } from "../../turn/request-routes";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { plain } from "../plain";
import { refusing } from "../refused";

/** What a composer control asks for. */
const KINDS = ["depth", "swipe"] as const;

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The chat a tool `at` a chat works on: the kit never runs one without a chat. */
function chatOf(call: AssistantCall): string {
  if (call.chat === null) throw new Error(`${call.tool} was run without a chat.`);
  return call.chat;
}

/** Runs a tool on the request routes' functions; a refusal in the request answers' words (a `RouteError`) is said to the model as the answer. */
async function requesting(call: AssistantCall, work: (requests: RequestOps, user: string, chat: string) => Promise<Reply>): Promise<Reply> {
  const chat = chatOf(call);
  return await refusing(call, () => work(requestOps(call.deps.turns()), call.scope.user, chat));
}

export const family: AssistantFamily = {
  name: "chat_requests",
  tools: [
    {
      name: "requests_list",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        return await requesting(call, async (requests, user, chat) => {
          const waiting = (await requests.waiting(user, chat)).requests;
          if (waiting.length === 0) return call.reply().line("requests_none", { chat });
          return call.reply().line("requests_listed", { chat, n: waiting.length, one: waiting.length === 1 }).data({ chat, requests: plain(waiting) });
        });
      },
    },
    {
      name: "request_hold",
      tier: "write",
      at: "chat",
      properties: { kind: oneOf(KINDS), choice: TEXT, words: TEXT },
      required: ["kind", "choice"],
      example: { kind: "depth", choice: "a-choice-the-control-offers" },
      async run(args, call) {
        return await requesting(call, async (requests, user, chat) => {
          const named = text(args.kind);
          const kind = KINDS.find((each) => each === named);
          const choice = text(args.choice);
          if (kind === undefined || choice === "") return call.reply().line("hold_needs_choice").fail();
          const words = text(args.words);
          const held = await requests.hold(user, chat, { kind, choice, ...(words === "" ? {} : { words }) });
          return receipt(call.reply().line("held", { kind }).data({ chat, request: plain(held.request) }), { changed: [`chat:${chat}:requests`], changes: [] });
        });
      },
    },
    {
      name: "request_withdraw",
      tier: "write",
      at: "chat",
      properties: { request: TEXT },
      required: ["request"],
      example: { request: "a-request-id" },
      async run(args, call) {
        return await requesting(call, async (requests, user, chat) => {
          const request = text(args.request);
          if (request === "") return call.reply().line("request_needed").fail();
          await requests.withdraw(user, chat, request);
          return receipt(call.reply().line("withdrawn", { request }).data({ chat, request, withdrawn: true }), { changed: [`chat:${chat}:requests`], changes: [] });
        });
      },
    },
    {
      name: "request_again",
      tier: "write",
      at: "chat",
      properties: { request: TEXT },
      required: ["request"],
      example: { request: "a-request-id" },
      async run(args, call) {
        return await requesting(call, async (requests, user, chat) => {
          const request = text(args.request);
          if (request === "") return call.reply().line("request_needed").fail();
          const held = await requests.again(user, chat, request);
          return receipt(call.reply().line("held_again", { request }).data({ chat, request: plain(held.request) }), { changed: [`chat:${chat}:requests`], changes: [] });
        });
      },
    },
    {
      name: "request_drop",
      tier: "write",
      at: "chat",
      properties: { request: TEXT },
      required: ["request"],
      example: { request: "a-request-id" },
      async run(args, call) {
        return await requesting(call, async (requests, user, chat) => {
          const request = text(args.request);
          if (request === "") return call.reply().line("request_needed").fail();
          await requests.drop(user, chat, request);
          return receipt(call.reply().line("dropped", { request }).data({ chat, request, dropped: true }), { changed: [`chat:${chat}:requests`], changes: [] });
        });
      },
    },
  ],
};
