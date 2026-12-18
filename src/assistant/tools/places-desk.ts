// The Assistant's `places_desk` family: what the user does on the Places page, for a user who asks the Assistant to do it or to check it. The reads
// are the chat's places as it plays them, a page at a time, and one place in full in its nine parts (its sources read live and its base, what the
// story changed there, its features, who and what is here, its ways, its access and state, its history and who knows of it), at the chat's newest
// turn or as it stood at one of its turns. The write is the owner's own words as a place's base, a change of the player's own placed after the
// chat's newest reply. Each calls the places' own functions the page's routes call (`placesOps`, `src/places/routes.ts`), which the story area
// gives once its routes are made, so each does what the page does, in the story's own words of refusal. The map is the `world` tools' to lay and
// walk (`map_view`, `map_lay`, `map_place`, `map_edit`), which a talk of a chat finds with tool_search. Words: `.tools/<tool>.md`,
// `.tools/places_desk.md`, `.prompts/places_desk-answers.md`.

import type { JsonValue } from "rp-harness/contracts";
import type { PlacesOps } from "../../places/routes";
import { type Reply, TEXT, WHOLE } from "../../iface/kit";
import { type AssistantCall, type AssistantFamily, receipt } from "../kit";
import { pointedAnswer } from "../outline";
import { plain } from "../plain";
import { refusing } from "../refused";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** What the Places page does, as functions (`placesOps`), which the story area gives once its routes are made. */
    places: () => PlacesOps;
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

/** Runs a tool on the places' functions; a refusal in the story's words (a `RouteError`) is said to the model as the answer. */
async function placing(call: AssistantCall, work: (places: PlacesOps, user: string, chat: string) => Promise<Reply>): Promise<Reply> {
  const places = call.deps.services.places?.();
  if (places === undefined) return call.reply().line("not_given").fail();
  const chat = chatOf(call);
  return await refusing(call, () => work(places, call.scope.user, chat));
}

export const family: AssistantFamily = {
  name: "places_desk",
  tools: [
    {
      name: "places_list",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { turn: TEXT, after: TEXT, limit: WHOLE },
      required: [],
      example: { limit: 20 },
      async run(args, call) {
        return await placing(call, async (places, user, chat) => {
          const turn = text(args.turn);
          const after = text(args.after);
          const sizes = await places.sizes(user, chat);
          const page = await places.list(user, chat, { turn: turn === "" ? undefined : turn, after: after === "" ? undefined : after, limit: Math.min(whole(args.limit) ?? sizes.default, sizes.most) });
          return call.reply().line("places_listed", { chat, n: page.items.length, one: page.items.length === 1, more: page.next !== null, next: page.next ?? "" }).data({ chat, ...(turn === "" ? {} : { turn }), page: plain(page) });
        });
      },
    },
    {
      name: "place_read",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { place: TEXT, turn: TEXT, at: TEXT, offset: WHOLE },
      required: ["place"],
      example: { place: "a-place-name", at: "/base" },
      async run(args, call) {
        return await placing(call, async (places, user, chat) => {
          const place = text(args.place);
          if (place === "") return call.reply().line("place_needed").fail();
          const turn = text(args.turn);
          const view = plain(await places.place(user, chat, place, turn === "" ? null : turn));
          const lines = { whole: "place_read", outline: "read_outline", piece: "read_piece", badPointer: "read_bad_pointer", nothingAt: "read_nothing_at" };
          return pointedAnswer(call.reply(), view, { at: text(args.at), offset: whole(args.offset), chars: call.settings.worldChars }, lines, { chat, place }, { chat, place, ...(turn === "" ? {} : { turn }) });
        });
      },
    },
    {
      name: "place_base_write",
      tier: "write",
      at: "chat",
      properties: { place: TEXT, text: TEXT },
      required: ["place", "text"],
      example: { place: "a-place-id", text: "The place as the user describes it." },
      async run(args, call) {
        return await placing(call, async (places, user, chat) => {
          const place = text(args.place);
          const words = typeof args.text === "string" ? args.text.trim() : "";
          if (place === "") return call.reply().line("place_needed").fail();
          if (words === "") return call.reply().line("base_needs_text").fail();
          const done = await places.base(user, chat, place, words);
          return receipt(call.reply().line("base_written", { place }).data({ chat, place, written: plain(done) }), { changed: [`chat:${chat}:place:${place}`], changes: [] });
        });
      },
    },
  ],
};
