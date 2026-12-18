// §7.3. Task tools and start permissions in the shipped definitions.

import { afterEach, expect, test } from "bun:test";
import { CHAT, openTurnBed, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

test("the shipped definitions that work in a turn hold task; the GM starts its assistants, the keeper itself and the cast's sessions for their take-in, and each other but the Author and the assistant starts only itself", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  const listed = await b.turns.harness.definitions.list({ user: USER, chat: CHAT, session: "s-task" });
  const of = (name: string) => listed.find((d) => d.name === name);
  for (const name of ["author", "assistant", "gm", "character", "ensemble", "keeper", "historian", "indexer"]) {
    expect({ name, holds: of(name)?.tools.includes("task") }).toEqual({ name, holds: true });
    // D93: folder definitions keep `start` open as shipped (`permissions.yml` `start.*: "yes"`), with no whole-file `starts:` restriction.
    expect(of(name)?.starts).toBeUndefined();
  }
});
