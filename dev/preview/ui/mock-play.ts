// The Play page's state in the preview (`GET /api/v1/chats/:chat/state`), answered from the recorded
// answers (test/ui/kept/play/recorded.ts): every chat plays the invented Fernwick world from a starter
// template, as RPE's state route answers it before any turn; "The orchard war" (`chat-orchard`) plays no
// world. The read-only GM sections use the corresponding starter world.
import { gmRoutes } from "../../../src/play/gm-read";
import { TAP_DEFAULTS } from "../../../src/play/settings";
import { MAP_DEFAULTS } from "../../../src/shared/map-config";
import { shippedTexts } from "../../../src/iface/texts";
import { makeBed, USER, CHAT } from "../../../test/play/bed";
import { callRoute } from "../../../test/app/call";
import { recordedNoWorld, recordedView } from "../../../test/ui/kept/play/recorded";

/** The preview's chat that plays no world. */
const NO_WORLD = "chat-orchard";

const answer = (status: number, body: unknown): Response => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** `GET /api/v1/chats/:chat/state`. */
export async function playAnswer(request: Request, chat: string): Promise<Response> {
  if (request.method !== "GET") return answer(405, { error: "The state takes GET." });
  return answer(200, chat === NO_WORLD ? recordedNoWorld(chat) : await recordedView({ chat }));
}
let gmReady: Promise<{ parts: ReturnType<typeof gmRoutes>[number] }> | null = null;
function loadGm() {
  return (gmReady ??= (async () => {
    const gm = await makeBed();
    await gm.plays("fantasy_town");
    const parts = gmRoutes({
      store: gm.store,
      settings: async () => ({ dueItems: 50, editOps: 64, taps: TAP_DEFAULTS, map: MAP_DEFAULTS }),
      texts: () => shippedTexts(),
      writeChatSetting: async () => { throw Error("Read-only preview."); },
    }).find((route) => route.path === "/api/v1/chats/:chat/gm/parts/:part")!;
    return { parts };
  })());
}

export async function gmAnswer(url: URL, part: string) {
  const { parts } = await loadGm();
  return answer(200, await callRoute(parts, { user: USER, params: { chat: CHAT, part }, query: Object.fromEntries(url.searchParams) }));
}
