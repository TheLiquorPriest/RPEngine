// A character's own calls' answers (item 10, B12), played through the stand-in Lumiverse on the scripted model with a ceiling on a
// tool's answer: the agent that plays a character is told where the whole of a clipped answer of its own call is kept in the turn's
// folder, and reads it there; the file of another agent's call (the Author's) and of another character's call stay out of its reach.
// Every name and text is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject } from "rp-harness/contract";
import type { RecordedRequest, Reply } from "rp-harness/testing/rig";
import { id8 } from "../../src/tree";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const SHARED = "workspace/shared/tides.md";

/** What the tools answered the calls just before `request`, in the order they were called: each answer's text. */
function results(request: RecordedRequest): string[] {
  const from = request.messages.findLastIndex((m) => m.role === "assistant");
  return request.messages.slice(from + 1).flatMap((m) => (m.role === "toolResult" ? [m.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n")] : []));
}

/** One answer that makes these calls at once, each a tool and its arguments. */
function calls(...made: [string, JsonObject][]): Reply {
  return { pieces: made.map(([call, args]) => ({ call, args })) };
}

/** The file a clipped answer just before `request` says its whole is in. */
function keptPath(request: RecordedRequest): string {
  const path = /The whole answer is in (\S+\.md)/.exec(results(request).join("\n"))?.[1];
  if (path === undefined) throw new Error(`No clipped answer names its file: ${results(request).join(" | ")}`);
  return path;
}

test("a character's agent reads the whole of its own call's clipped answer in the turn's folder, and neither the Author's nor another character's", async () => {
  let b: TurnBed | undefined;
  const folderOf = (name: string): string => {
    const row = b?.app.db.query<{ id: string }, [string, string]>("SELECT id FROM character WHERE user = ? AND name = ?").get(USER, name);
    if (row === null || row === undefined) throw new Error(`The cast holds no ${name}.`);
    return `workspace/cast/${id8(row.id)}/`;
  };
  const kept: { author?: string; bram?: string; wren?: string } = {};
  let wrenRead: string[] = [];
  const delegate = (plays: string): Reply => calls(["delegate", { agent: "character", brief: "The player waits on the pier.", plays }]);
  b = await openTurnBed({ legacyAuthor: true, 
    contextWindow: 200_000,
    global: "results:\n  clipChars: 300\n",
    off: ["rules/unsourced", "rules/perceptions-owed"],
    answers: [
      // The Author casts both and writes a long chart and a long page in each character's folder.
      calls(["cast_update", { operations: [{ op: "cast", who: "Wren Hale", as: "principal" }, { op: "cast", who: "Bram Tull", as: "principal" }] }], ["file_write", { path: SHARED, op: "write", text: "CHART-AUTHOR ".repeat(80) }]),
      () =>
        calls(
          ["file_write", { path: `${folderOf("Wren Hale")}log.md`, op: "write", text: "LOG-WREN ".repeat(80) }],
          ["file_write", { path: `${folderOf("Bram Tull")}log.md`, op: "write", text: "LOG-BRAM ".repeat(80) }],
        ),
      // The Author reads the chart, reaching file_read through tool_use: its answer is clipped, and its whole kept in the turn's folder.
      calls(["tool_use", { name: "file_read", args: { path: SHARED } }]),
      (request) => {
        kept.author = keptPath(request);
        return delegate("Bram Tull");
      },
      () => calls(["file_read", { path: `${folderOf("Bram Tull")}log.md` }]),
      (request) => {
        kept.bram = keptPath(request);
        return { pieces: [{ text: "I count the boats." }] };
      },
      delegate("Wren Hale"),
      () => calls(["file_read", { path: `${folderOf("Wren Hale")}log.md` }]),
      (request) => {
        kept.wren = keptPath(request);
        return calls(["file_read", { path: kept.wren }], ["file_read", { path: kept.bram ?? "" }], ["file_read", { path: kept.author ?? "" }]);
      },
      (request) => {
        wrenRead = results(request);
        return { pieces: [{ text: "I read my log and nothing else." }] };
      },
      replying("Wren looks at the water."),
    ],
  });
  beds.push(b);
  b.host.send(CHAT, "I wait on the pier.");
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type: "normal" });
  expect(out.error).toBeNull();
  await settledTurn(b, out.generationId!);

  // Each whole is kept in the turn's folder, a file to a call.
  for (const path of [kept.author, kept.bram, kept.wren]) expect(path).toMatch(/^sessions\/[^/]+\/turns\/[^/]+\/cache\/results\/[^/]+\.md$/);
  expect(new Set([kept.author, kept.bram, kept.wren]).size).toBe(3);
  // Her own call's whole is hers to read; the Author's and Bram's are refused, and nothing of them is shown.
  expect(wrenRead).toHaveLength(3);
  expect(wrenRead[0]).toContain("LOG-WREN");
  expect(wrenRead[0]).not.toContain("is outside the files you can see");
  for (const refused of wrenRead.slice(1)) {
    expect(refused).toContain("is outside the files you can see");
    for (const word of ["LOG-BRAM", "CHART-AUTHOR"]) expect(refused).not.toContain(word);
  }
}, 60_000);
