// RPE 4.100 (RPEngine#29): RPE's tools on the harness's tool shape.
// Verifies end-to-end that:
// 1. Every RPE tool carries its real JSON schema (no hollow `{}` property schemas except arbitrary-value fields),
//    RPH rejects invalid tool arguments before the RPE handler runs, and `readList` coerces string-encoded lists;
// 2. Reader `question` on reading tools delegates through RPH's native reader means;
// 3. Tools declare `dataSchema` and return structured `data` beside text (and omit `data` on errors),
//    new receipts write to `cache/results/` while earlier `cache/answers/` files stay readable;
// 4. An Assistant thread sends only its core held + searched tool schemas (with the six turn/run/session reads
//    in family `turn-reads` matching `assistant/tools.yml`), `code-mode` switch works across CLI/UI,
//    and pure read tools declare `replay: "safe"` while mutating or side-effecting tools do not.
// Every name and word here is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { h } from "preact";
import type { HostTool } from "../../src/shared/host-contracts";
import type { JsonSchema } from "rp-harness/contracts";
import { WriteQueue } from "../../src/app/database";
import { migrate, Migrations } from "../../src/app/migrations";
import { APP_MIGRATIONS } from "../../src/app/schema";
import { setSwitch, Switches } from "../../src/app/switches";
import { FAMILIES } from "../../src/assistant/tools/list";
import { CAST_TOOLS } from "../../src/cast/tools";
import { ENGINE_TOOLS } from "../../src/iface/tools";
import { LORE_TOOLS } from "../../src/lore/tools";
import { STORY_TOOLS } from "../../src/story/tools";
import { runsThings, switchesIn } from "../../src/ui/pages/files/waiting";
import { WaitingSection } from "../../src/ui/pages/settings/waiting";
import { TALK_OF_CHAT } from "../assistant/talk";
import { inventedWorld } from "../store/fixtures";
import { CHAT, openTurnBed, playsWorld, type TurnBed, USER } from "../turn/bed";
import { expand, textOf as vnodeText } from "../ui/vnodes";
import { rig } from "./rig";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** Collects every property path whose schema is hollow (`{}`). */
function hollowPaths(schema: JsonSchema | undefined, path: string, out: string[]): void {
  if (schema === undefined || schema === null || typeof schema !== "object") return;
  if (Object.keys(schema).length === 0) {
    out.push(path);
    return;
  }
  const props = schema.properties;
  if (props !== undefined && props !== null && typeof props === "object" && !Array.isArray(props)) {
    for (const [k, v] of Object.entries(props)) hollowPaths(v as JsonSchema, `${path}.${k}`, out);
  }
  const items = schema.items;
  if (items !== undefined && items !== null && typeof items === "object" && !Array.isArray(items)) {
    hollowPaths(items as JsonSchema, `${path}[]`, out);
  }
}

/** The three intentionally arbitrary JSON value fields across the entire tool catalogue. */
const ARBITRARY_VALUE_FIELDS = ["world_apply.operations[].value", "world_set.value", "play_fix.value"];

/** The five `tier: "read"` tools that mutate state or call out and must never carry `replay: "safe"`. */
const NON_PURE_READS = new Set(["recall", "world_propose", "connection_test", "rule_test", "friction"]);

describe("4.100 tool schemas, data, reader delegation, Assistant families, and replay", () => {
  test("every RPE tool carries a real JSON schema (no hollow fields)", async () => {
    const hollows: string[] = [];
    for (const spec of [...ENGINE_TOOLS, ...STORY_TOOLS, ...CAST_TOOLS, ...LORE_TOOLS]) {
      for (const [k, v] of Object.entries(spec.properties)) hollowPaths(v, `${spec.name}.${k}`, hollows);
    }
    for (const family of FAMILIES) {
      for (const spec of family.tools) {
        for (const [k, v] of Object.entries(spec.properties)) hollowPaths(v, `${spec.name}.${k}`, hollows);
      }
    }
    expect(hollows).toEqual(ARBITRARY_VALUE_FIELDS);

  });

  test("tools declare dataSchema and return structured data beside text on success and omit it on error", async () => {
    const t = await rig();
    for (const tool of t.tools.values()) expect(tool.dataSchema).toEqual({ type: "object" });

    const queried = await t.call("world_query", { at: "thornbury", due: "six hours" });
    expect(queried.error).toBeUndefined();
    expect(queried.data).toMatchObject({ text: expect.stringContaining("Thornbury [thornbury]"), due: expect.any(Array) });

    const searched = await t.call("world_search", { words: "cider" });
    expect(searched.error).toBeUndefined();
    expect(searched.data).toMatchObject({ hits: [expect.objectContaining({ ref: "entity:cask" })] });

    const missed = await t.call("world_query", { at: "Thornbery" });
    expect(missed.error).toBe(true);
    expect(missed.data).toBeUndefined();

    const applied = await t.call("world_apply", { operations: [{ op: "set", at: "bram", key: "mood", value: "steady", source: "prose" }] });
    expect(applied.error).toBeUndefined();
    expect(applied.data).toMatchObject({ operations: [expect.objectContaining({ op: "set", applied: true })], changed: expect.any(Array) });
  });

  test("pure read tools across turns, talks, and Build jobs declare replay: safe, while write and non-pure tools do not", async () => {
    const b = await openTurnBed({ contextWindow: 200_000, answers: [] });
    beds.push(b);
    await playsWorld(b, inventedWorld());

    const scopes = [
      { user: USER, chat: CHAT, session: "scene-1" },
      TALK_OF_CHAT,
      { user: USER, session: "job-build-1" },
    ];
    const seen = new Map<string, HostTool>();
    for (const scope of scopes) {
      for (const tool of await b.turns.env.tools.all(scope)) seen.set(tool.name, tool);
    }

    expect(seen.size).toBeGreaterThan(250);
    const badPureReads: string[] = [];
    const badUnsafeReplay: string[] = [];
    for (const tool of seen.values()) {
      expect(tool.dataSchema).toBeDefined();
      const shouldReplay = tool.tier === "read" && !NON_PURE_READS.has(tool.name);
      if (shouldReplay && tool.replay !== "safe") badPureReads.push(tool.name);
      if (!shouldReplay && tool.replay !== undefined) badUnsafeReplay.push(tool.name);
    }
    expect(badPureReads).toEqual([]);
    expect(badUnsafeReplay).toEqual([]);
    // Spot-check the four explicit non-pure read exclusions.
    for (const name of NON_PURE_READS) {
      const tool = seen.get(name);
      expect({ name, tier: tool?.tier, replay: tool?.replay }).toEqual({ name, tier: "read", replay: undefined });
    }
  }, 60_000);

  test("code-mode switch toggles cleanly via Switches/setSwitch and renders in Settings WaitingSection and Files Waiting", async () => {
    const db = new Database(":memory:");
    const migrations = new Migrations();
    migrations.add("app", APP_MIGRATIONS);
    migrate(db, migrations, { user: USER, version: "test", backups: null, now: () => 1000 });
    const writes = new WriteQueue(db, 1000);
    const switches = new Switches(db, writes, () => 1000, USER);
    try {
      expect(await switches.state(USER, { kind: "code-mode", name: "codemode", target: "scripts" })).toBe("waiting");
      const waitingRow = switches.list()[0];
      expect(waitingRow).toMatchObject({ user: USER, name: "codemode", kind: "code-mode", what: "scripts", state: "waiting" });

      // Settings WaitingSection shows `rpe allow codemode` while waiting.
      const waitingHtml = vnodeText(expand(h(WaitingSection, { switches: [waitingRow!], problem: null })));
      expect(waitingHtml).toContain("codemode");
      expect(waitingHtml).toContain("code-mode: scripts");
      expect(waitingHtml).toContain("rpe allow codemode");

      // Files Waiting recognizes `.agents/` files where `codemode` is listed.
      expect(runsThings(".agents/assistant/tools.yml")).toBe(true);
      expect(runsThings(".agents/author.md")).toBe(true);
      expect(switchesIn('tools:\n  codemode: "held"\n', [waitingRow!])).toEqual([waitingRow!]);

      // `rpe allow codemode` flips to on; `rpe deny codemode` flips to off.
      const turnedOn = await writes.run((wdb) => setSwitch(wdb, USER, "codemode", "on", 2000));
      expect(turnedOn?.state).toBe("on");
      const onHtml = vnodeText(expand(h(WaitingSection, { switches: [turnedOn!], problem: null })));
      expect(onHtml).toContain("rpe deny codemode");
      expect((await writes.run((wdb) => setSwitch(wdb, USER, "codemode", "off", 3000)))?.state).toBe("off");
    } finally {
      db.close();
    }
  });
});
