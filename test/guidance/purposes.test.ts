// Patch 4.01 §1.5 purpose-coverage and zero-problem loader check (`4.01-tasks.md` §1.5 & §4.76 (c)):
// Verifies that the real composed application's harness reports 0 problems across the shipped
// `guidance/` set, and that every way and purpose the product begins a run for resolves through a
// matching scenario section in the definition's folder files (never falling back to unsectioned
// general keys). Every name is invented.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AgentWay, RunAs } from "../../src/shared/host-contracts";
import { NO_SESSION } from "../../src/turn";
import { CHAT, openTurnBed, type TurnBed, USER } from "../turn/bed";
import { shippedTexts } from "./set";

const SHIPPED = shippedTexts();
const NON_AGENT_YAML = ["config.yml", "context.yml", "tools.yml", "permissions.yml", "skills.yml"] as const;

/** Parses a YAML file in `SHIPPED` into a plain record (or empty record if absent). */
function yamlOf(path: string): Record<string, unknown> {
  const raw = SHIPPED.get(path);
  if (raw === undefined) return {};
  const parsed: unknown = Bun.YAML.parse(raw);
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
}

/**
 * All scenario sections (`as.<way>`, `for.<purpose>`, `playing.user`, `session.<key>`) declared
 * across a folder definition's inheritance chain (`_all`, `_tier.<tier>`, `_lane.<lane>`, `<name>`),
 * matching RPH's `unsectionedFor` (`4.01-definitions.md` §4).
 */
function declaredSections(name: string): Set<string> {
  const meta = yamlOf(`.agents/${name}/agent.yml`);
  const tier = typeof meta.tier === "string" ? meta.tier : "none";
  const lane = typeof meta.lane === "string" ? meta.lane : "none";
  const chain = ["_all"];
  if (tier !== "none") chain.push(`_tier.${tier}`);
  if (lane !== "none") chain.push(`_lane.${lane}`);
  chain.push(name);

  const sections = new Set<string>();
  for (const folder of chain) {
    for (const file of NON_AGENT_YAML) {
      const doc = yamlOf(`.agents/${folder}/${file}`);
      for (const prefix of ["as", "for", "session"] as const) {
        const block = doc[prefix];
        if (typeof block === "object" && block !== null && !Array.isArray(block)) {
          for (const key of Object.keys(block as Record<string, unknown>)) sections.add(`${prefix}.${key}`);
        }
      }
      const playing = doc["playing"];
      if (typeof playing === "object" && playing !== null && !Array.isArray(playing) && Object.hasOwn(playing, "user")) {
        sections.add("playing.user");
      }
    }
  }
  return sections;
}

/** Mirrors RPH's `unsectionedFor` check on folder definitions (`4.01-definitions.md` §4). */
function missingFor(name: string, run: RunAs): { ways?: AgentWay[]; purpose?: string } | undefined {
  const sections = declaredSections(name);
  const missingPurpose = run.purpose !== undefined && !sections.has(`for.${run.purpose}`) ? run.purpose : undefined;
  const matchedPurpose = run.purpose !== undefined && missingPurpose === undefined;
  const matchedPlaysUser = run.playsUser === true && sections.has("playing.user");
  const matchedSession = run.session !== undefined && sections.has(`session.${run.session}`);
  const ways = run.ways ?? [];
  const matchedWay = ways.length > 0 && ways.some((w) => sections.has(`as.${w}`));
  const missingWays = ways.length > 0 && !matchedWay && !matchedPurpose && !matchedPlaysUser && !matchedSession ? [...ways] : undefined;
  if (missingPurpose === undefined && missingWays === undefined) return undefined;
  return {
    ...(missingWays !== undefined ? { ways: missingWays } : {}),
    ...(missingPurpose !== undefined ? { purpose: missingPurpose } : {}),
  };
}

/** Every way and purpose the product begins a run for (`4.01-tasks.md` §1.5 & §4.76 (c)). */
const PRODUCT_RUNS: readonly { agent: string; run: RunAs; label: string }[] = [
  // director
  { agent: "director", run: { ways: ["session"] }, label: "director as session" },
  { agent: "director", run: { ways: ["helper"], purpose: "referee" }, label: "director for referee" },
  { agent: "director", run: { ways: ["job"], purpose: "offscreen" }, label: "director for offscreen" },
  { agent: "director", run: { ways: ["session", "job"], purpose: "owed" }, label: "director for owed" },
  { agent: "director", run: { ways: ["session"], purpose: "tidy" }, label: "director for tidy" },
  // co-writer
  { agent: "co-writer", run: { ways: ["session"] }, label: "co-writer as session" },
  { agent: "co-writer", run: { ways: ["session", "job"], purpose: "owed" }, label: "co-writer for owed" },
  { agent: "co-writer", run: { ways: ["helper"], purpose: "lore" }, label: "co-writer for lore" },
  { agent: "co-writer", run: { ways: ["helper"], purpose: "told" }, label: "co-writer for told" },
  { agent: "co-writer", run: { ways: ["session"], purpose: "tidy" }, label: "co-writer for tidy" },
  // gm
  { agent: "gm", run: { ways: ["session"] }, label: "gm as session" },
  { agent: "gm", run: { ways: ["helper"], purpose: "ruling" }, label: "gm for ruling" },
  { agent: "gm", run: { ways: ["helper"], purpose: "spot" }, label: "gm for spot" },
  { agent: "gm", run: { ways: ["helper"], purpose: "deliver" }, label: "gm for deliver" },
  { agent: "gm", run: { ways: ["helper"], purpose: "map" }, label: "gm for map" },
  { agent: "gm", run: { ways: ["session"], purpose: "tidy" }, label: "gm for tidy" },
  // co-gm
  { agent: "co-gm", run: { ways: ["helper"], purpose: "ruling" }, label: "co-gm for ruling" },
  { agent: "co-gm", run: { ways: ["helper"], purpose: "spot" }, label: "co-gm for spot" },
  { agent: "co-gm", run: { ways: ["helper"], purpose: "deliver" }, label: "co-gm for deliver" },
  { agent: "co-gm", run: { ways: ["helper"], purpose: "map" }, label: "co-gm for map" },
  // keeper
  { agent: "keeper", run: { ways: ["session"] }, label: "keeper as session" },
  { agent: "keeper", run: { ways: ["session", "job"], purpose: "owed" }, label: "keeper for owed" },
  { agent: "keeper", run: { ways: ["helper"], purpose: "table" }, label: "keeper for table" },
  { agent: "keeper", run: { ways: ["session"], purpose: "scene-end" }, label: "keeper for scene-end" },
  { agent: "keeper", run: { ways: ["session", "job"], purpose: "chapter" }, label: "keeper for chapter" },
  { agent: "keeper", run: { ways: ["session", "job"], purpose: "known" }, label: "keeper for known" },
  { agent: "keeper", run: { ways: ["session"], purpose: "tidy" }, label: "keeper for tidy" },
  // clerk
  { agent: "clerk", run: { ways: ["session"] }, label: "clerk as session" },
  { agent: "clerk", run: { ways: ["session", "job"], purpose: "owed" }, label: "clerk for owed" },
  { agent: "clerk", run: { ways: ["helper"], purpose: "table" }, label: "clerk for table" },
  { agent: "clerk", run: { ways: ["helper"], purpose: "deliver" }, label: "clerk for deliver" },
  { agent: "clerk", run: { ways: ["session", "job"], purpose: "build-further" }, label: "clerk for build-further" },
  { agent: "clerk", run: { ways: ["session", "job"], purpose: "books" }, label: "clerk for books" },
  { agent: "clerk", run: { ways: ["session"], purpose: "tidy" }, label: "clerk for tidy" },
  // character & ensemble (`prepare` is the user's understudy press, which belongs to `character` alone)
  ...(["character", "ensemble"] as const).flatMap((agent) => [
    { agent, run: { ways: ["session"] } as RunAs, label: `${agent} as session` },
    { agent, run: { ways: ["session"], purpose: "table" } as RunAs, label: `${agent} for table` },
    { agent, run: { ways: ["session"], purpose: "asked" } as RunAs, label: `${agent} for asked` },
    { agent, run: { ways: ["session"], purpose: "take-in" } as RunAs, label: `${agent} for take-in` },
    { agent, run: { ways: ["helper"], purpose: "batch" } as RunAs, label: `${agent} for batch` },
    { agent, run: { ways: ["session"], purpose: "in-order" } as RunAs, label: `${agent} for in-order` },
    { agent, run: { ways: ["session"], purpose: "weigh" } as RunAs, label: `${agent} for weigh` },
    { agent, run: { ways: ["session"], purpose: "mend" } as RunAs, label: `${agent} for mend` },
    { agent, run: { ways: ["session"], purpose: "tidy" } as RunAs, label: `${agent} for tidy` },
  ]),
  { agent: "character", run: { ways: ["session"], purpose: "prepare" }, label: "character for prepare" },
  { agent: "character", run: { ways: ["session"], playsUser: true }, label: "character playing.user" },
  { agent: "character", run: { ways: ["session"], purpose: "table", playsUser: true }, label: "character playing.user for table" },
  // narrator
  { agent: "narrator", run: { ways: ["session"] }, label: "narrator as session" },
  { agent: "narrator", run: { ways: ["session"], purpose: "part" }, label: "narrator for part" },
  { agent: "narrator", run: { ways: ["session"], purpose: "tidy" }, label: "narrator for tidy" },
  // author
  { agent: "author", run: { ways: ["session"] }, label: "author as session" },
  { agent: "author", run: { ways: ["helper"] }, label: "author as helper" },
  { agent: "author", run: { ways: ["job"], purpose: "bootstrap" }, label: "author as job for bootstrap" },
  { agent: "author", run: { ways: ["session"], purpose: "tidy" }, label: "author for tidy" },
  // assistant
  { agent: "assistant", run: { ways: ["talk"] }, label: "assistant as talk" },
  { agent: "assistant", run: { ways: ["job"], purpose: "mend-turn" }, label: "assistant for mend-turn" },
  // utility & Build definitions
  { agent: "editor", run: { ways: ["helper"] }, label: "editor as helper" },
  { agent: "historian", run: { ways: ["job"] }, label: "historian as job" },
  { agent: "historian", run: { ways: ["helper"] }, label: "historian as helper" },
  { agent: "indexer", run: { ways: ["job"] }, label: "indexer as job" },
  { agent: "indexer", run: { ways: ["job-helper"] }, label: "indexer as job-helper" },
  { agent: "indexer", run: { ways: ["job-helper"], purpose: "batch" }, label: "indexer for batch" },
  { agent: "mapper", run: { ways: ["job"] }, label: "mapper as job" },
  { agent: "mapper", run: { ways: ["job-helper"] }, label: "mapper as job-helper" },
  { agent: "mapper", run: { ways: ["fork"] }, label: "mapper as fork" },
  { agent: "reader", run: { ways: ["reader"] }, label: "reader as reader" },
  { agent: "build-describe-map", run: { ways: ["job"] }, label: "build-describe-map as job" },
  { agent: "build-import-lore", run: { ways: ["job"] }, label: "build-import-lore as job" },
  { agent: "build-index-text", run: { ways: ["job"] }, label: "build-index-text as job" },
  { agent: "build-propose-routines", run: { ways: ["job"] }, label: "build-propose-routines as job" },
  { agent: "build-refine", run: { ways: ["job"] }, label: "build-refine as job" },
];

let bed: TurnBed;
beforeAll(async () => {
  bed = await openTurnBed({ answers: [] });
});
afterAll(async () => {
  await bed.close();
});

describe("patch 4.01 §1.5 purpose coverage and shipped loader health (4.76 (c))", () => {
  test("the harness loader reports zero problems across the entire shipped guidance set", async () => {
    const scope = { user: USER, chat: CHAT, session: NO_SESSION };
    expect(await bed.turns.harness.problems(scope)).toEqual([]);
  });

  test("every way and purpose the product begins a run for resolves with a declared scenario section (never falling to general keys)", async () => {
    const scope = { user: USER, chat: CHAT, session: NO_SESSION };
    const active = new Set((await bed.turns.harness.definitions.list(scope)).filter((d) => !d.off).map((d) => d.name));
    const unsectioned: { label: string; missing: unknown }[] = [];
    const stacks = await Promise.all(
      PRODUCT_RUNS.map(async (entry) => {
        expect(active.has(entry.agent)).toBe(true);
        const missing = missingFor(entry.agent, entry.run);
        if (missing !== undefined) unsectioned.push({ label: entry.label, missing });
        return await bed.turns.harness.definitions.stack(scope, entry.agent, { run: entry.run });
      }),
    );
    for (const stack of stacks) expect(stack.length).toBeGreaterThan(0);
    expect(unsectioned).toEqual([]);
  }, 60_000);

  test("character playing.user carries its own dedicated playing.user scenario section", () => {
    expect(declaredSections("character").has("playing.user")).toBe(true);
  });

  test("an unsectioned invented purpose is caught as falling back to general keys", () => {
    expect(missingFor("director", { ways: ["session"], purpose: "nonexistent-purpose" })).toEqual({ purpose: "nonexistent-purpose" });
  });
});
