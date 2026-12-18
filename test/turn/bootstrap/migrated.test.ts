// The bootstrap for chats a migration carried (plan §12, §15): the Migration page starts the same job for the
// chats it names, or for every chat the migration carried, one after another; RPH runs as many at once as
// the user's setting allows and the rest wait for a place; the answer says which started and which were
// refused, and why. Played through the stand-in Lumiverse on the scripted model, with the user's setting
// of one job at a time. Every name and text is invented.

import { afterEach, expect, test } from "bun:test";
import { BOOTSTRAP_PATH } from "../../../src/turn/bootstrap";
import { type BootBed, openBootBed } from "./rig";

const beds: BootBed[] = [];
afterEach(async () => {
  for (const { b } of beds.splice(0)) await b.close();
});

test("the batch's body is a list of chat ids or the word for every chat the migration carried", async () => {
  const boot = await openBootBed({ answers: [] });
  beds.push(boot);
  expect(await boot.call("POST", BOOTSTRAP_PATH, {}, { chats: "all" })).toEqual({ status: 400, body: { error: expect.stringContaining("does not take this body") } });
  expect(await boot.call("POST", BOOTSTRAP_PATH, {}, { chats: "migrated" })).toEqual({ status: 200, body: { started: [], refused: [] } });
});
