// The play panels' taps, on RPE's typed routes (plan §14, §15.4; PlanChatUI-P2): a panel's action (money,
// a group, gear, a vehicle, the palette's), each ✎ correction and an edit of operations ("Make this a
// property") go to `POST /api/v1/chats/:chat/taps` as typed calls carrying the panel's Tell choice. RPE
// tells what each is: one that manages is his own edit, recorded at once; one that goes with his next
// message is held as his request (or taken back, where the same tap is pressed again); one with words, a
// chip or Send now is played now; and its answer says which, given back as today's `{staged}` or
// `{messageId}`. An Undo goes by the id the answer gave, to
// `POST /api/v1/chats/:chat/edits/:edit/undo`, not as today's Undo chip. RPE answers a tap it turns down
// with `applied: false` and its words, which come back as the refusal they are. His word on a question a
// lane set to Confirm waits on (the chip under its reply) goes to the question's answer route, and Resume on a stopped turn's activity
// line (a chip of the turn's, `halted:`) to the turn's go-on route. The chat's own choices (the World page: knowledge tracking, the
// narrator's view, the tidy-up switch) are read and set as the chat's settings, at its level, through the settings routes (PlanChatUI-P4
// item 2); the engine choice goes with the old engines and is not offered.

import { takeStop } from "../play/source";
import type { RequestBody } from "../../../frontend/registry";
import type { TapAsk } from "../../../shared/api";
import type { JsonValue } from "../../../shared/json";
import type { NarratorView } from "../../../shared/narrator-view";
import type { ResultBodies } from "../../../shared/protocol";
import type { CallContext, CallFile, ServedBody } from "../client";
import { realityOf, Refusal } from "../client";
import { replyOf } from "../../client";
import { CARRY_REPORT_CHIP, HALTED_CHIP, IMPROVISED_CHIP, NEXT_MESSAGE_CHIP, OBJECTION_CHIP, UNDERSTUDY_CHIP, WHOLE_FILES_CHIP } from "../../../shared/state-view";
import { goOnWords } from "../../halted";
import { uuidV4 } from "../../uuid";

type Of<T extends RequestBody["type"]> = Extract<RequestBody, { type: T }>;

/** The chat a request is for: the one it names, else the App's. */
function chatOf(request: { chatId?: string }, ctx: CallContext): string {
  const chat = request.chatId ?? ctx.chat();
  if (chat === null) throw new Refusal("not_found", "No chat is open to do that in.");
  return chat;
}

/** What the tap's own variant of `lre.fix` is as the route takes it. */
function fixOf(request: Of<"lre.fix">): { hint: string } | { time: string } | { thing: JsonValue } | { things: JsonValue[]; label: string } | { entity: string; field: string; value: JsonValue } {
  if ("hint" in request) return { hint: request.hint };
  if ("time" in request) return { time: request.time };
  if ("thing" in request) return { thing: request.thing as unknown as JsonValue };
  if ("things" in request) return { things: request.things as unknown as JsonValue[], label: request.label };
  return { entity: request.entity, field: request.field, value: request.value };
}

/** Sends a tap, saying the reality the App shows where it names one; its refusal, answered as `applied: false` with its words, is thrown as one. */
async function tap(ctx: CallContext, chat: string, body: TapAsk) {
  const reply = await ctx.client.call("POST /api/v1/chats/:chat/taps", { chat }, { body: { ...body, ...realityOf(ctx) } });
  if (!reply.applied) throw new Refusal("bad_request", reply.words);
  return reply;
}

/** The settings each of the chat's own choices is, as a config file writes it. */
const CHOICE = { tracked: "secrets.tracked", knowledge: "secrets.narrator.knowledge", secrets: "secrets.narrator.secrets", tidy: "things.tidy" } as const;

/** A question's chip carries the question's id after this. */
const APPROVAL_CHIP = "approval:";

/**
 * The chat's own choices, set where the request names them (null takes the chat's own away, so it follows the world's or his own),
 * then read back: each as the chat's own level sets it, none where it sets none.
 */
async function choices(ctx: CallContext, chat: string, request: Of<"lre.chat.knowledge">): Promise<ResultBodies["lre.chat.knowledge"]> {
  const writes: [string, JsonValue][] = [];
  if (request.knowledge !== undefined) writes.push([CHOICE.tracked, request.knowledge]);
  if (request.narrator !== undefined) writes.push([CHOICE.knowledge, request.narrator?.knowledge ?? null], [CHOICE.secrets, request.narrator?.secrets ?? null]);
  if (request.tidy !== undefined) writes.push([CHOICE.tidy, request.tidy]);
  let read = null;
  for (const [key, value] of writes) read = await ctx.client.call("PUT /api/v1/settings", {}, { body: { level: "chat", chat, key, value } });
  const narrow = read === null ? await ctx.client.call("GET /api/v1/settings/values", {}, { query: { chat, under: Object.values(CHOICE).join(",") } }) : null;
  const own = (key: string): JsonValue | undefined => narrow ? narrow.own?.[key] : read?.settings.find((s) => s.key === key)?.set.find((l) => l.level === "chat")?.value;
  const tracked = own(CHOICE.tracked);
  const knows = own(CHOICE.knowledge);
  const secrets = own(CHOICE.secrets);
  const inForce = (key: string): JsonValue | undefined => narrow ? narrow.values[key] : read?.settings.find((s) => s.key === key)?.value;
  const narrator = knows === undefined && secrets === undefined ? null : ({ knowledge: knows ?? inForce(CHOICE.knowledge), secrets: secrets ?? inForce(CHOICE.secrets) } as NarratorView);
  const tidy = own(CHOICE.tidy);
  return { knowledge: typeof tracked === "boolean" ? tracked : null, narrator, ...(typeof tidy === "boolean" ? { tidy } : {}) };
}

export const calls: CallFile = {
  name: "play",
  takes: (request) =>
    request.type === "lre.cancel" ||
    request.type === "lre.action" ||
    request.type === "lre.fix" ||
    request.type === "lre.edit" ||
    (request.type === "lre.chat.knowledge" && request.engine === undefined) ||
    (request.type === "lre.marker" && request.kind === "time" && request.preview !== true) ||
    (request.type === "lre.chip" && (request.choice === "undo" || request.chip.startsWith(APPROVAL_CHIP) || request.chip.startsWith(HALTED_CHIP) || request.chip.startsWith(NEXT_MESSAGE_CHIP) || request.chip.startsWith(WHOLE_FILES_CHIP) || request.chip.startsWith(CARRY_REPORT_CHIP) || request.chip.startsWith(IMPROVISED_CHIP) || request.chip.startsWith(UNDERSTUDY_CHIP) || request.chip.startsWith(OBJECTION_CHIP))),
  async serve(request, ctx): Promise<ServedBody> {
    switch (request.type) {
      case "lre.cancel": {
        const { chatId: chat, turn } = request;
        if (ctx.looking() || !chat?.trim() || chat !== ctx.chat() || !turn?.trim() || request.confirmTurn !== turn || !takeStop(ctx.client, chat, turn, request.target)) throw new Refusal("conflict", "This turn is no longer available to stop.");
        // A joined answer belongs to a different target. Never redirect or repeat this press.
        const { run, generation, epoch, attempt, rev, sessionIncarnation } = request.target;
        const op = uuidV4();
        const query = { run, generation, epoch, attempt, rev, op, confirmTurn: turn, ...(sessionIncarnation && { sessionIncarnation }) };
        const { stopped, receipt } = replyOf(await ctx.client.call("POST /api/v1/chats/:chat/turns/:turn/stop", { chat, turn }, { query, singleAttempt: true }));
        if (typeof stopped !== "boolean" || !receipt || receipt.op !== op || receipt.requested !== "stopTurn" ||
            receipt.generation !== generation || receipt.observed !== rev || !receipt.argsDigest ||
            (receipt.target !== turn && !(receipt.state === "refused" && receipt.target === "")) ||
            !["requested", "pending", "effective", "refused", "uncertain"].includes(receipt.state) ||
            (stopped && receipt.state !== "effective")) throw new Refusal("internal", "No Stop receipt was returned.");
        return { cancelled: stopped, receipt };
      }
      case "lre.action": {
        const chat = chatOf(request, ctx);
        const reply = await tap(ctx, chat, { kind: "action", action: request.action, params: request.params, source: request.source, ...(request.text === undefined ? {} : { text: request.text }), ...(request.now === true ? { now: true } : {}), ...(request.tell === undefined ? {} : { tell: request.tell }) });
        // A press that does not manage: held for his next message (false: the same press again took it back), or played now as his message.
        if (reply.asked !== undefined) return "held" in reply.asked ? { staged: reply.asked.held !== null } : { messageId: reply.asked.message };
        return { applied: true, pending: false, undo: reply.undo, ...(reply.words === "" ? {} : { said: reply.words }) };
      }
      case "lre.fix": {
        const chat = chatOf(request, ctx);
        const { undo } = await tap(ctx, chat, { kind: "fix", fix: fixOf(request), ...("tell" in request && request.tell !== undefined ? { tell: request.tell } : {}) });
        return { pending: false, undo };
      }
      case "lre.edit": {
        const chat = chatOf(request, ctx);
        const { undo } = await tap(ctx, chat, { kind: "ops", ops: request.ops as unknown as JsonValue[] });
        return { pending: false, undo };
      }
      case "lre.chip": {
        const chat = chatOf(request, ctx);
        if (request.chip.startsWith(HALTED_CHIP)) {
          // Resume as it stood: RPE asks Lumiverse for the reply, which goes on with the turn's work.
          const answer = replyOf(await ctx.client.call("POST /api/v1/chats/:chat/turns/:turn/go-on", { chat, turn: request.chip.slice(HALTED_CHIP.length) }, { body: {} }));
          return { applied: "started" in answer, pending: false, said: goOnWords(answer) };
        }
        if (request.chip.startsWith(NEXT_MESSAGE_CHIP)) {
          const choice = request.choice === "wait" ? "wait" : "go on";
          const remember = request.payload?.remember === true;
          const answer = await ctx.client.call("POST /api/v1/chats/:chat/next-message/answer", { chat }, { body: { choice, ...(remember ? { remember: true } : {}) } });
          return { applied: answer.answered, pending: false };
        }
        if (request.chip.startsWith(APPROVAL_CHIP)) {
          const approval = request.chip.slice(APPROVAL_CHIP.length);
          const answer = await ctx.client.call("POST /api/v1/chats/:chat/approvals/:approval/answer", { chat, approval }, { body: { go: request.choice === "go" } });
          return { applied: answer.answered, pending: false };
        }
        if (request.chip.startsWith(WHOLE_FILES_CHIP)) {
          const targetChat = request.chip.slice(WHOLE_FILES_CHIP.length) || chat;
          const choice = request.choice === "bring_up_to_date" ? "bring_up_to_date" : "play_as_is";
          const answer = await ctx.client.call("POST /api/v1/chats/:chat/whole-files/answer", { chat: targetChat }, { body: { choice } });
          return {
            applied: answer.answered,
            pending: false,
            ...(answer.openFiles ? { said: "Some definitions need your manual choice on the Files page before they can be split." } : {}),
          };
        }
        if (request.chip.startsWith(CARRY_REPORT_CHIP)) {
          const targetChat = request.chip.slice(CARRY_REPORT_CHIP.length) || chat;
          await ctx.client.call("POST /api/v1/agents/carry-report/seen", {}, { body: { chat: targetChat } });
          return { applied: true, pending: false };
        }
        if (request.chip.startsWith(UNDERSTUDY_CHIP)) {
          const targetChat = request.chip.slice(UNDERSTUDY_CHIP.length) || chat;
          await ctx.client.call("POST /api/v1/chats/:chat/understudy/seen", { chat: targetChat }, {});
          return { applied: true, pending: false };
        }
        if (request.chip.startsWith(OBJECTION_CHIP)) {
          const rest = request.chip.slice(OBJECTION_CHIP.length);
          const sep = rest.lastIndexOf(":");
          const turnParam = sep >= 0 ? rest.slice(0, sep) || "-" : "-";
          const idParam = sep >= 0 ? rest.slice(sep + 1) : rest;
          const action = request.choice === "revise" ? "revise" : "keep";
          await ctx.client.call("POST /api/v1/chats/:chat/turns/:turn/objections/:id", { chat, turn: turnParam, id: idParam }, { body: { action } });
          return { applied: true, pending: false };
        }
        if (request.chip.startsWith(IMPROVISED_CHIP)) {
          const rest = request.chip.slice(IMPROVISED_CHIP.length);
          const sep = rest.lastIndexOf(":");
          const turnParam = sep >= 0 ? rest.slice(0, sep) || "-" : "-";
          const idParam = sep >= 0 ? rest.slice(sep + 1) : rest;
          const action = request.choice === "mend" ? "mend" : request.choice === "strike" ? "strike" : "accept";
          const text = typeof request.payload?.text === "string" ? request.payload.text : undefined;
          await ctx.client.call(
            "POST /api/v1/chats/:chat/turns/:turn/improvised/:id",
            { chat, turn: turnParam, id: idParam },
            { body: { action, ...(text !== undefined ? { text } : {}) } },
          );
          return { applied: true, pending: false };
        }
        const reply = await ctx.client.call("POST /api/v1/chats/:chat/edits/:edit/undo", { chat, edit: request.chip });
        return { applied: reply.applied, pending: false, ...(reply.words === "" ? {} : { said: reply.words }) };
      }
      case "lre.chat.knowledge":
        return await choices(ctx, chatOf(request, ctx), request);
      case "lre.marker": {
        if (request.kind !== "time") throw new Refusal("internal", "The play calls take the clock's time controls alone.");
        const reply = await ctx.client.call("POST /api/v1/chats/:chat/time", { chat: chatOf(request, ctx) }, { body: { control: request.control, scope: request.scope, to: request.to, ...realityOf(ctx) } });
        if (!reply.applied && reply.words !== "") throw new Refusal("bad_request", reply.words);
        return { pending: false, undo: reply.undo };
      }
      default:
        throw new Refusal("internal", `The play calls do not take ${request.type}.`);
    }
  },
};
