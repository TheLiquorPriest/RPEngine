// The Assistant's small reads of the pages' routes that no other family held: what each agent is given by name (`agents_given`), the web search provider
// (`web_provider_read`, never its key), what runs a command or calls out (`switches_read`), and the session measurement's kept reports
// (`session_measurements`, `session_measurement`). Each tool is called once through a talk of a chat, as RPH calls a host tool, and answers true. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { ToolResult } from "../../src/shared/host-contracts";
import { STARTER_WORLDS } from "../../src/packs/index";
import { WEB_PART } from "../../src/turn/web";
import { openTurnBed, playsWorld, type TurnBed } from "../turn/bed";
import { linesOf, TALK_OF_CHAT, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** An answer that is true: no error, and a line that says what it did. */
function true_(name: string, answer: ToolResult | undefined): void {
  expect({ name, error: answer?.error, said: linesOf(answer).length > 0, lines: answer?.error ? linesOf(answer) : [] }).toEqual({ name, error: undefined, said: true, lines: [] });
}

test("every small read answers true when it is called once through a talk of a chat, and the web provider's key is never given", async () => {
  const b: TurnBed = await openTurnBed({ answers: [] });
  beds.push(b);
  const make = STARTER_WORLDS.modern_slice_of_life;
  if (make === undefined) throw new Error("no starter world");
  await playsWorld(b, make("modern_slice_of_life", "modern_slice_of_life"));
  const key = "key-of-the-invented-provider-0001";
  await b.app.secrets.write(WEB_PART, { address: "https://search.example.invalid/", key });
  // A report kept as the page keeps it: by its route, which gives the id.
  const kept = await b.page<{ id: string }>("POST", "/api/v1/sessions/measurements", { ran: 900, connection: "Harbour", model: "a-model", judge: { connection: "Harbour", model: "a-judge" }, script: "a-hash", modes: [], recommendation: "Carry the records." });
  const offer = await talkOffer(b, TALK_OF_CHAT);

  true_("agents_given", await offer.call("agents_given", {}));
  const web = await offer.call("web_provider_read", {});
  true_("web_provider_read", web);
  expect(JSON.stringify(web)).toContain("search.example.invalid");
  expect(JSON.stringify(web)).not.toContain(key);
  true_("switches_read", await offer.call("switches_read", {}));
  true_("session_measurements", await offer.call("session_measurements", {}));
  true_("session_measurement", await offer.call("session_measurement", { id: kept.body.id }));
}, 60_000);
