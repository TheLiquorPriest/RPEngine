// Starting the bootstrap (plan §12, §13.5): the player starts a job for a chat whose lead is the Author and
// whose brief is the `bootstrap` skill's text as the chat's files give it, with what the player chose to
// relive and the token limit the setting gives, both handed to the job by name; the user's edit of the
// skill is the next job's brief; a second start while one runs is refused in words; and the chat's page
// reads its bootstrap jobs with how each ended. Played through the stand-in Lumiverse on the scripted
// model. Every name and text is invented.

import { afterEach, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JobView } from "../../../src/shared/host-contracts";
import { RouteTable } from "../../../src/app";
import { BOOTSTRAP_CHAT_PATH, bootstrapRoutes, BootstrapJobs } from "../../../src/turn/bootstrap";
import { CHAT, USER } from "../bed";
import { type BootBed, openBootBed } from "./rig";

const beds: BootBed[] = [];
afterEach(async () => {
  for (const { b } of beds.splice(0)) await b.close();
});

test("the routes take their places in RPE's route table", () => {
  const table = new RouteTable();
  table.add("bootstrap", bootstrapRoutes({ jobs: new BootstrapJobs({ turns: () => { throw new Error("not mounted"); } }), carried: async () => [], sizes: () => ({ default: 50, most: 500 }) }));
  expect(table.list().map((r) => `${r.method} ${r.path} ${r.access}`)).toEqual([
    "POST /api/v1/chats/:chat/bootstrap page",
    "GET /api/v1/chats/:chat/bootstrap page",
    "GET /api/v1/chats/:chat/bootstrap/jobs page",
    "POST /api/v1/chats/:chat/bootstrap/:job/answer page",
    "GET /api/v1/bootstrap page",
    "POST /api/v1/bootstrap page",
  ]);
});

// A start is never refused for the skill being off (e578d7aa3).
test("a start is refused in words for a chat Lumiverse does not hold, and goes ahead with no brief where the skill is switched off", async () => {
  const boot = await openBootBed({ answers: [], off: ["rules/turn-unrecorded", "skills/bootstrap"] });
  beds.push(boot);
  expect(await boot.call("POST", BOOTSTRAP_CHAT_PATH, { chat: "chat-nowhere" }, {})).toEqual({ status: 404, body: { error: "No bootstrap job was started: There is no chat chat-nowhere for this RPE's Lumiverse user." } });
  // With the skill switched off a start goes ahead with no brief (e578d7aa3).
  const off = await boot.call<JobView>("POST", BOOTSTRAP_CHAT_PATH, { chat: CHAT }, {});
  expect([off.status, off.body.brief]).toEqual([200, ""]);
  expect(await boot.call("POST", BOOTSTRAP_CHAT_PATH, { chat: CHAT }, { relive: 3 })).toEqual({ status: 400, body: { error: expect.stringContaining("does not take this body") } });
});

test("the start carries each relive word with the skill's own line for it, and the skill's line for no choice, as the user's edit of the skill has them", async () => {
  const boot = await openBootBed({ answers: [] });
  beds.push(boot);
  const shipped = await boot.jobs.startShown(USER, CHAT);
  expect(shipped.relive).toEqual(["outline", "key moments", "all"]);
  expect(shipped.means.map((m) => m.word)).toEqual(["outline", "key moments", "all"]);
  expect(shipped.means[0]?.line).toContain("in outline");
  expect(shipped.noChoice).toContain("Done enough");

  // His own copy of the skill words them his way, and leaves one word out of its list: that word has no line, and no choice none.
  const own = join(boot.b.app.paths.files, ".skills", "bootstrap");
  await mkdir(own, { recursive: true });
  const body = ["# Reading the past", "", "## Reliving", "", "- **`outline`:** Each of them hears the past told once.", "- **all:** Each of them lives every evening of it again.", "", "## Limits", "", "- **No choice:** not this list's."];
  await writeFile(join(own, "SKILL.md"), `---\nname: bootstrap\ndescription: The past, his way.\n---\n${body.join("\n")}\n`, "utf8");
  const edited = await boot.jobs.startShown(USER, CHAT);
  expect([edited.means, edited.noChoice]).toEqual([
    [
      { word: "outline", line: "Each of them hears the past told once." },
      { word: "all", line: "Each of them lives every evening of it again." },
    ],
    null,
  ]);
});
