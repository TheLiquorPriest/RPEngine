// The Assistant's `chats` family, the model the other families copy: a talk of a chat and a talk of no chat are each offered
// `chats_list` in its family and can call it, and it lists what the Chats page's route lists; a turn's run is offered none of the
// Assistant's tools. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { inventedWorld } from "../store/fixtures";
import { CHAT, openTurnBed, playsWorld, type TurnBed, USER } from "../turn/bed";
import { familyListSource, familyModules, FAMILY_LIST } from "../../scripts/assistant/families";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

test("a talk of a chat and a talk of no chat each find chats_list in the chats family and call it, and it lists what the Chats page lists", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  await playsWorld(b, inventedWorld());
  const page = await b.page<{ chats: unknown[] }>("GET", "/api/v1/chats");
  expect(page.status).toBe(200);
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    expect(offer.family("chats_list")).toBe("chats");
    const answer = await offer.call("chats_list");
    expect(answer?.error).toBeUndefined();
    expect(linesOf(answer)).toEqual(["1 chat, the most recently played first, then those never played, by name; 1 of them plays a world (its `world` is true). Which world each plays, and how many chats play each world, world_chats says."]);
    expect(dataOf(answer)).toEqual([{ chats: page.body.chats } as never]);
    expect(page.body.chats).toMatchObject([{ id: CHAT, played: false, world: true }]);
  }
  // A turn's run, and a job's of no chat, are offered none of the Assistant's tools.
  expect((await talkOffer(b, { user: USER, chat: CHAT, session: "turn-session" })).names).not.toContain("chats_list");
  expect((await talkOffer(b, { user: USER, session: "job-session" })).names).not.toContain("chats_list");
});

test("the list of families is what the folder holds", () => {
  expect(readFileSync(FAMILY_LIST, "utf8")).toBe(familyListSource(familyModules()));
});
