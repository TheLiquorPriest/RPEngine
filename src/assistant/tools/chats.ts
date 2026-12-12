// The Assistant's `chats` family: the chats, as the Chats page lists them (`GET /api/v1/chats`, `src/turn/chats.ts`). The model the
// other families copy: one file, one `family` export, the service the page's route calls, and its words in `.tools/` and `.prompts/`.

import { listChats } from "../../turn/chats";
import type { AssistantFamily } from "../kit";

export const family: AssistantFamily = {
  name: "chats",
  tools: [
    {
      name: "chats_list",
      tier: "read",
      replay: "safe",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        const chats = await listChats(call.deps.turns(), call.scope.user, call.deps.chatName);
        const reply = call.reply();
        if (chats.length === 0) return reply.line("chats_none");
        // How many of them play a world, counted here so that nothing needs counting.
        const playing = chats.filter((c) => c.world).length;
        return reply.line("chats_listed", { n: chats.length, one: chats.length === 1, playing, onePlaying: playing === 1 }).data({ chats: chats.map((c) => ({ ...c })) });
      },
    },
  ],
};
