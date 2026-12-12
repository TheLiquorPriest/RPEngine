// The Play page's state in the preview (`GET /api/v1/chats/:chat/state`), answered from the recorded
// answers (test/ui/kept/play/recorded.ts): every chat plays the invented Fernwick world from a starter
// template, as RPE's state route answers it before any turn; "The orchard war" (`chat-orchard`) plays no
// world. The stand-in plays no tap: the Play page's other routes are answered as RPE answers a route it
// does not have.

import { recordedNoWorld, recordedView } from "../../../test/ui/kept/play/recorded";

/** The preview's chat that plays no world. */
const NO_WORLD = "chat-orchard";

const answer = (status: number, body: unknown): Response => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** `GET /api/v1/chats/:chat/state`. */
export async function playAnswer(request: Request, chat: string): Promise<Response> {
  if (request.method !== "GET") return answer(405, { error: "The state takes GET." });
  return answer(200, chat === NO_WORLD ? recordedNoWorld(chat) : await recordedView({ chat }));
}
