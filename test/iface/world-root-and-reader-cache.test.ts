// Regression tests for:
// 1. Whole-world root `world_query { at: "world", depth: "full" }` bounding (>100 KB worlds compact
//    under 96 KB with `_truncated` metadata while small worlds, single-place, single-entity, and
//    finite-depth queries stay 100% verbatim).
// 2. Byte-capped, single-entry-capped, TTL-evicted `READER_SOURCE_CACHE` in `src/iface/kit.ts`.

import { afterEach, describe, expect, test } from "bun:test";
import type { JsonObject } from "rp-harness/contracts";
import type { ToolCtx } from "../../src/shared/host-contracts";
import { clearReaderSourceCache, hostTool, READER_SOURCE_LIMITS, readerSourceCacheStats } from "../../src/iface/kit";
import { Lines } from "../../src/iface/texts";
import type { WorldDoc } from "../../src/shared/world";
import { dataOf, rig, texts, world } from "./rig";

function largeWorld(entityCount = 160): WorldDoc {
  const base = world();
  const entities: WorldDoc["entities"] = { ...base.entities };
  const verboseBio = "A detailed account of daily duties, trade connections, family ties, seasonal routes, and workshop inventory kept on file across many seasons. ".repeat(6);
  for (let i = 0; i < entityCount; i++) {
    const id = `villager_${i}`;
    entities[id] = {
      id,
      kind: "character",
      name: `Villager ${i}`,
      tier: "background",
      fields: {
        place: i % 2 === 0 ? "common_room" : "market_square",
        role: `Artisan #${i}`,
        bio: verboseBio,
        routine: `Opens the shutter at dawn, tends stall #${i} in the market, tallies stock before dusk. ${verboseBio}`,
        history: `Settled in the valley years ago and kept careful ledgers for workshop #${i}. ${verboseBio}`,
      },
      relations: [],
    };
  }
  return { ...base, entities };
}

describe("world_query whole-world root depth: full bounding", () => {
  test("bounds >100 KB root world_query { at: 'world', depth: 'full' } strictly under 96 KB with _truncated metadata while keeping single-place/entity and finite depths verbatim", async () => {
    const t = await rig({}, largeWorld(160));
    try {
      const rootFull = await t.call("world_query", { at: "world", depth: "full" });
      expect(rootFull.error).toBeFalsy();
      const rawText = texts(rootFull).join("\n");
      expect(Buffer.byteLength(rawText, "utf8")).toBeLessThanOrEqual(96 * 1024);

      const data = dataOf(rootFull);
      expect(data._truncated).toBe(true);
      expect(Number(data.originalBytes)).toBeGreaterThan(100 * 1024);
      expect(Number(data.shownBytes)).toBeLessThanOrEqual(92 * 1024);
      expect(typeof data.note).toBe("string");
      expect(String(data.note)).toContain("depth");
      // Hierarchy & IDs are preserved so callers can drill into any place or entity.
      expect(rawText).toContain("common_room");
      expect(rawText).toContain("villager_0");

      // Single-entity query at depth: "full" stays 100% verbatim (no _truncated).
      const oneEntity = await t.call("world_query", { at: "villager_0", depth: "full" });
      expect(oneEntity.error).toBeFalsy();
      expect((oneEntity.data as JsonObject | undefined)?._truncated).toBeUndefined();
      expect(texts(oneEntity).join("\n")).toContain("Artisan #0");
      expect(texts(oneEntity).join("\n")).toContain("workshop #0");

      // Finite depth (depth: 1) at world root stays 100% verbatim (no _truncated).
      const rootDepth1 = await t.call("world_query", { at: "world", depth: 1 });
      expect(rootDepth1.error).toBeFalsy();
      expect((rootDepth1.data as JsonObject | undefined)?._truncated).toBeUndefined();
    } finally {
      await t.writes.close();
      t.store.close();
    }
  });

  test("leaves small-world root world_query { at: 'world', depth: 'full' } (<96 KB) completely unaltered", async () => {
    const t = await rig({}, world());
    try {
      const small = await t.call("world_query", { at: "world", depth: "full" });
      expect(small.error).toBeFalsy();
      expect((small.data as JsonObject | undefined)?._truncated).toBeUndefined();
      expect(texts(small).join("\n")).toContain("Thornbury");
    } finally {
      await t.writes.close();
      t.store.close();
    }
  });
});

describe("READER_SOURCE_CACHE byte budget, single-entry cap, and TTL", () => {
  afterEach(() => clearReaderSourceCache());

  function makeDummyTool(payloadFn: () => string) {
    const lines = Lines.parse("---\nlines:\n  question_none: No reader.\n---", "dummy");
    return hostTool(
      {
        name: "dummy_read",
        family: "state",
        tier: "read",
        replay: "safe",
        properties: { question: { type: "string" } },
        required: [],
        example: {},
        async run(_args, call) {
          return call.reply().tree(payloadFn());
        },
      },
      { description: "Dummy read tool", arguments: {} },
      {
        lines,
        part: "dummy",
        call: (base) => base,
      },
    );
  }

  function ctx(callId: string, parked: boolean): ToolCtx {
    return {
      scope: { user: "u1", chat: "c1", session: "s1", turn: "t1" },
      agent: { id: "a1", definition: "gm" },
      run: "run-1",
      callId,
      signal: new AbortController().signal,
      onUpdate: () => undefined,
      reader: async () =>
        parked
          ? ({ content: [], park: { kind: "reader" } } as unknown as ReturnType<NonNullable<ToolCtx["reader"]>> extends Promise<infer R> ? R : never)
          : { content: [{ type: "text", text: "done" }] },
    };
  }

  test("skips caching single payloads > 4 MB, enforces 16 MB total byte cap oldest-first, and evicts after 5-minute TTL", async () => {
    clearReaderSourceCache();
    expect(READER_SOURCE_LIMITS.maxBytes).toBe(16 * 1024 * 1024);
    expect(READER_SOURCE_LIMITS.singleMaxBytes).toBe(4 * 1024 * 1024);
    expect(READER_SOURCE_LIMITS.ttlMs).toBe(5 * 60_000);

    // 1. Single entry > 4 MB is NOT cached.
    let currentPayload = "x".repeat(4 * 1024 * 1024 + 1024);
    const tool = makeDummyTool(() => currentPayload);
    await tool.run({ question: "summarize" } as JsonObject, ctx("huge-1", true));
    expect(readerSourceCacheStats()).toEqual({ entries: 0, bytes: 0 });

    // 2. Six 3 MB parked entries (= 18 MB) must evict the oldest to stay <= 16 MB (at most 5 entries = ~15 MB).
    currentPayload = "y".repeat(3 * 1024 * 1024);
    for (let i = 0; i < 6; i++) {
      await tool.run({ question: "summarize" } as JsonObject, ctx(`park-${i}`, true));
    }
    const stats = readerSourceCacheStats();
    expect(stats.entries).toBe(5);
    expect(stats.bytes).toBeLessThanOrEqual(READER_SOURCE_LIMITS.maxBytes);

    // 3. Completing a parked entry frees its bytes immediately.
    await tool.run({ question: "summarize" } as JsonObject, ctx("park-5", false));
    const afterDone = readerSourceCacheStats();
    expect(afterDone.entries).toBe(4);
    expect(afterDone.bytes).toBeLessThan(stats.bytes);

    // 4. Entries older than 5 minutes are evicted on TTL check.
    const expired = readerSourceCacheStats(Date.now() + READER_SOURCE_LIMITS.ttlMs + 1_000);
    expect(expired).toEqual({ entries: 0, bytes: 0 });
  });
});
