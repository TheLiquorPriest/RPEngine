// The tidy by itself at a turn's end (item 10): where he switched it on, once the turn's reply has landed the
// tree is tidied by every kind's setting; switched off, as shipped, a turn removes nothing. Played through the
// stand-in Lumiverse on the scripted model. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, type TurnBedOptions, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** A bed whose chat holds a workspace file nobody has written for ten days, after its first turn placed the chat. */
async function played(options: Pick<TurnBedOptions, "global">): Promise<{ b: TurnBed; old: string }> {
  const b = await openTurnBed({ ...options, answers: [replying("The keeper trims the wick."), replying("Rain on the glass.")] });
  beds.push(b);
  b.host.send(CHAT, "I watch the lamp.");
  await settledTurn(b, (await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET })).generationId!);
  const folders = (await b.turns.chats.folders(USER, CHAT))!;
  const old = join(b.app.paths.files, "chats", folders.character, folders.chat, "workspace", "shared", "old-chart.md");
  await mkdir(join(old, ".."), { recursive: true });
  await writeFile(old, "an old chart");
  const then = (Date.now() - 10 * 86_400_000) / 1000;
  await utimes(old, then, then);
  return { b, old };
}

async function nextTurn(b: TurnBed): Promise<void> {
  b.host.send(CHAT, "I listen to the rain.");
  await settledTurn(b, (await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET })).generationId!);
}

test("switched on, the tidy runs once a turn's reply has landed, by every kind's setting", async () => {
  const { b, old } = await played({ global: "retention:\n  workspaceDays: 5\nstorage:\n  tidy:\n    auto: true\n    everyHours: 0\n" });
  await nextTurn(b);
  await b.until("the tidy to finish after taking the old workspace file", () => !existsSync(old) && b.logged.some(l => l.message.startsWith("RPE tidied the files by itself")));
  expect(b.logged.some((l) => l.message.startsWith("RPE tidied the files by itself"))).toBe(true);
});

test("as shipped the tidy is off: a turn's end removes nothing, whatever the other settings say", async () => {
  const { b, old } = await played({ global: "retention:\n  workspaceDays: 5\n" });
  await nextTurn(b);
  expect(existsSync(old)).toBe(true);
  expect(b.logged.some((l) => l.message.startsWith("RPE tidied"))).toBe(false);
});
