// The Assistant's `story_desk` family: what the user does on the Story page, for a user who asks the Assistant to do it or to check it. The reads
// are the story record of a chat (at its newest turn or as it stood at one of its turns), its timeline of chapters, scenes and beats, what the
// record covers of the chat with the prompt's window, the story so far as the next briefing gives it, the history window's marker, and how RPE's
// hide of old messages in Lumiverse stands. The writes are the player's own changes the page makes: an item of the record corrected or struck (or
// its strike taken back), and Unhide all, which shows again every message RPE hid in Lumiverse. Each calls the story's own functions the page's
// routes call (`storyOps`, `src/story/routes.ts`; `unhidden`, `src/story/hide/routes.ts`; the marker's own reading, `src/adapter/lumiverse/mount.ts`),
// which the story area and the Lumiverse adapter give once their routes are made, so each does what the page does, in the story's own words of
// refusal. Words: `.tools/<tool>.md`, `.tools/story_desk.md`, `.prompts/story_desk-answers.md`.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ChatWindow } from "../../adapter/lumiverse/window-view";
import { OBJECT, oneOf, type Reply, TEXT, WHOLE, YES_NO } from "../../iface/kit";
import { isRecord } from "../../shared/json";
import type { HistoryHide } from "../../story/hide";
import { unhidden } from "../../story/hide/routes";
import type { StoryOps } from "../../story/routes";
import { LIST_PARTS, type StoryListPart } from "../../story/shapes";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { pointedAnswer } from "../outline";
import { plain } from "../plain";
import { refusing } from "../refused";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** What the Story page does, as functions (`storyOps`), which the story area gives once its routes are made. */
    story: () => StoryOps;
    /** RPE's hide of old messages in Lumiverse, as the page's status and Unhide all read it, which the story area gives once its routes are made. */
    hide: () => HistoryHide;
    /** The chat's history window as its marker reads it, which the Lumiverse adapter gives once its routes are made. */
    chatWindow: () => ChatWindow;
  }
}

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function whole(value: JsonValue | undefined): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

/** The chat a tool `at` a chat works on: the kit never runs one without a chat. */
function chatOf(call: AssistantCall): string {
  if (call.chat === null) throw new Error(`${call.tool} was run without a chat.`);
  return call.chat;
}

/** Runs a tool on the story's functions; a refusal in the story's words (a `RouteError`) is said to the model as the answer. */
async function storying(call: AssistantCall, work: (story: StoryOps, user: string, chat: string) => Promise<Reply>): Promise<Reply> {
  const story = call.deps.services.story?.();
  if (story === undefined) return call.reply().line("not_given").fail();
  const chat = chatOf(call);
  return await refusing(call, () => work(story, call.scope.user, chat));
}

/** A list of the record, by the name the page gives it. */
function partOf(value: JsonValue | undefined): StoryListPart | undefined {
  const named = text(value);
  return LIST_PARTS.find((each) => each === named);
}

/** The lines a view of the story is read with. */
function linesOf(line: string) {
  return { whole: line, outline: "read_outline", piece: "read_piece", badPointer: "read_bad_pointer", nothingAt: "read_nothing_at" };
}

export const family: AssistantFamily = {
  name: "story_desk",
  tools: [
    {
      name: "story_read",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { turn: TEXT, part: oneOf(LIST_PARTS), skip: WHOLE, at: TEXT, offset: WHOLE },
      required: [],
      example: { part: "thread", at: "/model/thread" },
      async run(args, call) {
        return await storying(call, async (story, user, chat) => {
          const turn = text(args.turn);
          const view = plain(await story.read(user, chat, { turn: turn === "" ? undefined : turn, part: partOf(args.part), skip: whole(args.skip) }));
          return pointedAnswer(call.reply(), view, { at: text(args.at), offset: whole(args.offset), chars: call.settings.worldChars }, linesOf("story_read"), { chat }, { chat, ...(turn === "" ? {} : { turn }) });
        });
      },
    },
    {
      name: "story_timeline",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { after: TEXT, limit: WHOLE },
      required: [],
      example: { limit: 20 },
      async run(args, call) {
        return await storying(call, async (story, user, chat) => {
          const after = text(args.after);
          const page = await story.timeline(user, chat, { after: after === "" ? undefined : after, limit: whole(args.limit) });
          return call.reply().line("timeline_read", { chat, n: page.items.length, one: page.items.length === 1, more: page.next !== null, next: page.next ?? "" }).data({ chat, page: plain(page) });
        });
      },
    },
    {
      name: "story_coverage",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { at: TEXT, offset: WHOLE },
      required: [],
      example: {},
      async run(args, call) {
        return await storying(call, async (story, user, chat) => {
          const view = plain(await story.coverage(user, chat));
          return pointedAnswer(call.reply(), view, { at: text(args.at), offset: whole(args.offset), chars: call.settings.worldChars }, linesOf("coverage_read"), { chat }, { chat });
        });
      },
    },
    {
      name: "story_so_far",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { at: TEXT, offset: WHOLE },
      required: [],
      example: {},
      async run(args, call) {
        return await storying(call, async (story, user, chat) => {
          const view = plain(await story.soFar(user, chat));
          return pointedAnswer(call.reply(), view, { at: text(args.at), offset: whole(args.offset), chars: call.settings.worldChars }, linesOf("so_far_read"), { chat }, { chat });
        });
      },
    },
    {
      name: "story_correct",
      tier: "write",
      at: "chat",
      properties: { id: TEXT, fields: OBJECT },
      required: ["id", "fields"],
      example: { id: "an-item-id", fields: { text: "The corrected words." } },
      async run(args, call) {
        return await storying(call, async (story, user, chat) => {
          const id = text(args.id);
          if (id === "") return call.reply().line("correct_needs_item").fail();
          const fields = args.fields;
          if (!isRecord(fields) || Object.keys(fields).length === 0) return call.reply().line("correct_needs_fields").fail();
          const done = await story.correct(user, chat, { id, fields });
          return receipt(call.reply().line("corrected", { id, anyUnread: done.said.length > 0 }).data({ chat, correction: plain(done) }), { changed: [`chat:${chat}:story:${id}`], changes: [] });
        });
      },
    },
    {
      name: "story_strike",
      tier: "write",
      at: "chat",
      properties: { id: TEXT, struck: YES_NO, why: TEXT },
      required: ["id"],
      example: { id: "an-item-id", why: "it did not happen" },
      async run(args, call) {
        return await storying(call, async (story, user, chat) => {
          const id = text(args.id);
          if (id === "") return call.reply().line("strike_needs_item").fail();
          const struck = args.struck !== false;
          const why = text(args.why);
          const done = await story.strike(user, chat, { id, struck, ...(why === "" ? {} : { why }) });
          const reply = call.reply().line(done.changed ? (struck ? "struck" : "strike_taken_back") : "strike_unchanged", { id }).data({ chat, strike: plain(done) });
          return done.changed ? receipt(reply, { changed: [`chat:${chat}:story:${id}`], changes: [] }) : reply;
        });
      },
    },
    {
      name: "story_hidden",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        const hide = call.deps.services.hide?.();
        if (hide === undefined) return call.reply().line("not_given").fail();
        const chat = chatOf(call);
        return await refusing(call, async () => {
          const status = await hide.status(call.scope.user, chat);
          return call.reply().line(status.count === 0 ? "hidden_none" : "hidden_read", { chat, count: status.count, on: status.on, running: status.running, failed: status.failed !== null }).data({ chat, hide: plain(status) });
        });
      },
    },
    {
      name: "story_unhide",
      tier: "write",
      at: "chat",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        const hide = call.deps.services.hide?.();
        if (hide === undefined) return call.reply().line("not_given").fail();
        const chat = chatOf(call);
        return await refusing(call, async () => {
          const done = await unhidden(hide, call.scope.user, chat);
          const data: JsonObject = { chat, shown: done.shown, calls: done.calls };
          return receipt(call.reply().line(done.shown === 0 ? "unhidden_none" : "unhidden", { chat, shown: done.shown, calls: done.calls, oneShown: done.shown === 1, oneCall: done.calls === 1 }).data(data), { changed: done.shown === 0 ? [] : [`chat:${chat}:hidden`], changes: [] });
        });
      },
    },
    {
      name: "chat_window",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        const window = call.deps.services.chatWindow?.();
        if (window === undefined) return call.reply().line("not_given").fail();
        const chat = chatOf(call);
        return await refusing(call, async () => {
          const marker = await window(call.scope.user, chat);
          return call.reply().line(marker.on ? "window_on" : "window_off", { chat, above: marker.above, uncovered: marker.uncovered }).data({ chat, window: plain(marker) });
        });
      },
    },
  ],
};
