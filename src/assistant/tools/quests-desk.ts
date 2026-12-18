// The Assistant's `quests_desk` family: what the user reads on the Quests page, for a user who asks the Assistant to read it or to check it: the
// player's journal (each quest the player may see, with the stages the player may see, at the chat's newest turn or as it stood at one of its
// turns), the chat's quests in brief a page at a time, and one quest in full with every write made to it. Each calls the quests' own functions the
// page's routes call (`questsOps`, `src/quests/routes.ts`), which the story area gives once its routes are made, so each does what the page does,
// in the story's own words of refusal. The quests' stages are the Author's to move (a talk of a chat finds the world tools with tool_search); the
// page has no write. Words: `.tools/<tool>.md`, `.tools/quests_desk.md`, `.prompts/quests_desk-answers.md`.

import type { JsonValue } from "rp-harness/contracts";
import { type Reply, TEXT, WHOLE } from "../../iface/kit";
import type { QuestsOps } from "../../quests/routes";
import type { AssistantCall, AssistantFamily } from "../kit";
import { pointedAnswer } from "../outline";
import { plain } from "../plain";
import { refusing } from "../refused";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** What the Quests page does, as functions (`questsOps`), which the story area gives once its routes are made. */
    quests: () => QuestsOps;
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

/** Runs a tool on the quests' functions; a refusal in the story's words (a `RouteError`) is said to the model as the answer. */
async function questing(call: AssistantCall, work: (quests: QuestsOps, user: string, chat: string) => Promise<Reply>): Promise<Reply> {
  const quests = call.deps.services.quests?.();
  if (quests === undefined) return call.reply().line("not_given").fail();
  const chat = chatOf(call);
  return await refusing(call, () => work(quests, call.scope.user, chat));
}

/** The lines a view of the quests is read with. */
function linesOf(line: string) {
  return { whole: line, outline: "read_outline", piece: "read_piece", badPointer: "read_bad_pointer", nothingAt: "read_nothing_at" };
}

export const family: AssistantFamily = {
  name: "quests_desk",
  tools: [
    {
      name: "journal_read",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { turn: TEXT, at: TEXT, offset: WHOLE },
      required: [],
      example: {},
      async run(args, call) {
        return await questing(call, async (quests, user, chat) => {
          const turn = text(args.turn);
          const view = plain(await quests.journal(user, chat, turn === "" ? null : turn));
          return pointedAnswer(call.reply(), view, { at: text(args.at), offset: whole(args.offset), chars: call.settings.worldChars }, linesOf("journal_read"), { chat }, { chat, ...(turn === "" ? {} : { turn }) });
        });
      },
    },
    {
      name: "quests_list",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { after: TEXT, limit: WHOLE },
      required: [],
      example: { limit: 20 },
      async run(args, call) {
        return await questing(call, async (quests, user, chat) => {
          const after = text(args.after);
          const sizes = await quests.sizes(user, chat);
          const page = await quests.list(user, chat, { after: after === "" ? undefined : after, limit: Math.min(whole(args.limit) ?? sizes.default, sizes.most) });
          return call.reply().line("quests_listed", { chat, n: page.items.length, one: page.items.length === 1, more: page.next !== null, next: page.next ?? "" }).data({ chat, page: plain(page) });
        });
      },
    },
    {
      name: "quest_read",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { quest: TEXT, at: TEXT, offset: WHOLE },
      required: ["quest"],
      example: { quest: "a-quest-name" },
      async run(args, call) {
        return await questing(call, async (quests, user, chat) => {
          const quest = text(args.quest);
          if (quest === "") return call.reply().line("quest_needed").fail();
          const view = plain(await quests.quest(user, chat, quest));
          return pointedAnswer(call.reply(), view, { at: text(args.at), offset: whole(args.offset), chars: call.settings.worldChars }, linesOf("quest_read"), { chat, quest }, { chat, quest });
        });
      },
    },
  ],
};
