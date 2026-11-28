// RPE on RPH's seat (RPH build 2, pi durable): each root session's database in its session's own
// folder. A chat whose scene an earlier build opened, keeping it in its file, plays its next turn on
// the seat, and that file is never written again. Every name is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, type TurnBedOptions, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(options: TurnBedOptions): Promise<TurnBed> {
  const b = await openTurnBed(options);
  beds.push(b);
  return b;
}

/** Every file under `dir`, by its path from it. */
async function filesUnder(dir: string): Promise<string[]> {
  const found = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  return found.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1)).sort();
}

describe("RPE on RPH's seat", () => {
  test("a chat with a session an earlier build kept open in its file plays its next turn on the seat, and the file stays byte for byte as it was", async () => {
    const b = await bed({ earlierBuild: true, answers: [replying("The keeper nods at the stairs."), replying("Gulls wheel over the lamp room.")] });
    b.host.send(CHAT, "I climb to the lamp room.");
    const first = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(first.error).toBeNull();
    await settledTurn(b, first.generationId!);
    const folders = b.turns.chats.folders(USER, CHAT)!;
    const sessions = join(b.app.paths.files, "chats", folders.character, folders.chat, "sessions");
    const [session] = await readdir(sessions);
    const file = join(sessions, session!, `${session}.jsonl`);
    const before = await readFile(file);
    expect(await filesUnder(join(sessions, session!))).not.toContain("rph.sqlite");

    // RPE starts again as this build: the scene's next turn plays on the seat.
    await b.restart();
    b.host.send(CHAT, "I ask about the birds.");
    const second = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(second.error).toBeNull();
    expect(second.reply?.content).toBe("Gulls wheel over the lamp room.");
    expect(await settledTurn(b, second.generationId!)).toMatchObject({ status: "done" });

    // The same session played on, its database in its folder beside the file, which holds exactly what it held.
    expect(await readdir(sessions)).toEqual([session!]);
    const held = await filesUnder(join(sessions, session!));
    expect(held).toContain("rph.sqlite");
    // The turn played on the seat keeps its folder as before: its trace and each agent's transcript, which the Turn page reads.
    const secondFolder = held.filter((f) => /^turns\/turn-2-[^/]+\//.test(f));
    expect(secondFolder.some((f) => f.endsWith("/trace.jsonl"))).toBe(true);
    expect(secondFolder.some((f) => /\/transcripts\/author-[^/]+\.jsonl$/.test(f))).toBe(true);
    expect(Buffer.compare(await readFile(file), before)).toBe(0);
    // The Sessions page reads it through RPH: one open session, with both turns.
    const listed = await b.turns.harness.sessions.list(USER, CHAT);
    expect(listed.sessions.map((s) => ({ id: s.id, state: s.state, turns: s.turns }))).toEqual([{ id: session!, state: "open", turns: 2 }]);
  });
});
