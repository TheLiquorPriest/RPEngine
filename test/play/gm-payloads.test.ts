// Focused tests for GM read payload slimming, pagination, real refused/held reads,
// `/gm/things` vs `/gm/things/picks` split, and retired `whole()` 16-route fan-out.

import { describe, expect, test } from "bun:test";
import { GONE_FIELD } from "../../src/engine/scope";
import { shippedTexts } from "../../src/iface/index";
import { gmRoutes } from "../../src/play/gm-read";
import { TAP_DEFAULTS } from "../../src/play/settings";
import { MAP_DEFAULTS } from "../../src/shared/map-config";
import type { GmRosterEntry, GmView } from "../../src/shared/state-view";
import { Refusal, type CallContext } from "../../src/ui/kept/client";
import { callRoute } from "../app/call";
import { CHAT, makeBed, USER } from "./bed";

async function gmRig() {
  const bed = await makeBed();
  const { doc } = await bed.plays("modern_slice_of_life");
  const routes = gmRoutes({
    store: bed.store,
    settings: async () => ({ dueItems: 50, editOps: 64, taps: TAP_DEFAULTS, map: MAP_DEFAULTS }),
    texts: () => shippedTexts(),
    writeChatSetting: async () => {},
  });
  const at = (path: string) => {
    const found = routes.find((r) => r.path === path);
    if (!found) throw new Error(`missing route ${path}`);
    return found;
  };
  return {
    bed,
    doc,
    parts: at("/api/v1/chats/:chat/gm/parts/:part"),
    things: at("/api/v1/chats/:chat/gm/things"),
    picks: at("/api/v1/chats/:chat/gm/things/picks"),
  };
}

describe("GM payload slimming, real refused/held reads, and pickers split", () => {
  test("gm/parts/entities paginates, filters by q and includeGone, returns slim cards, and keeps full detail on ?id=", async () => {
    const r = await gmRig();
    const goneId = Object.keys(r.doc.entities).find((id) => id !== r.doc.pov)!;
    await r.bed.writes.run(() => {
      r.bed.store.user(USER).addOwnerChanges(CHAT, [
        { lane: "engine", op: "set", value: { type: "set", entity: goneId, field: GONE_FIELD, value: true }, by: "gm", source: "gm" },
      ]);
    });

    const page1 = (await callRoute(r.parts, {
      params: { chat: CHAT, part: "entities" },
      query: { limit: "2" },
      user: USER,
    })) as { value: Record<string, unknown>[]; next: string | null; total: number };
    expect(page1.value).toHaveLength(2);
    expect(page1.next).toBe(String(page1.value[1]!.id));
    expect(page1.total).toBeGreaterThan(2);
    for (const card of page1.value) {
      expect(card).not.toHaveProperty("sheet");
      expect(card).not.toHaveProperty("fields");
      expect(card).not.toHaveProperty("relations");
      expect(card).not.toHaveProperty("levels");
      expect(card).not.toHaveProperty("class");
    }

    const page2 = (await callRoute(r.parts, {
      params: { chat: CHAT, part: "entities" },
      query: { limit: "2", cursor: page1.next! },
      user: USER,
    })) as unknown as { value: GmRosterEntry[] };
    expect(page2.value.length).toBeGreaterThan(0);
    expect(page2.value[0]!.id > page1.next!).toBe(true);

    const hiddenGone = (await callRoute(r.parts, {
      params: { chat: CHAT, part: "entities" },
      query: { q: goneId },
      user: USER,
    })) as unknown as { value: GmRosterEntry[] };
    expect(hiddenGone.value.some((e) => e.id === goneId)).toBe(false);

    const withGone = (await callRoute(r.parts, {
      params: { chat: CHAT, part: "entities" },
      query: { q: goneId, includeGone: "true" },
      user: USER,
    })) as unknown as { value: GmRosterEntry[] };
    expect(withGone.value.some((e) => e.id === goneId)).toBe(true);

    const single = (await callRoute(r.parts, {
      params: { chat: CHAT, part: "entities" },
      query: { id: r.doc.pov },
      user: USER,
    })) as { value: Record<string, unknown>[] };
    expect(single.value).toHaveLength(1);
    expect(single.value[0]).toHaveProperty("fields");
    expect(single.value[0]).toHaveProperty("relations");
    expect(single.value[0]).toHaveProperty("sheet");
  });

  test("gm/parts refused and held read real store/approval/request rows with matching outline counts", async () => {
    const r = await gmRig();
    await r.bed.writes.run((db) => {
      db.run(
        "CREATE TABLE IF NOT EXISTS approval (user TEXT NOT NULL, id TEXT NOT NULL, chat TEXT NOT NULL, turn TEXT, job TEXT, agent TEXT NOT NULL, call TEXT NOT NULL, tool TEXT NOT NULL, lane TEXT NOT NULL, args TEXT NOT NULL, asked INTEGER NOT NULL, state TEXT NOT NULL, answer TEXT, answered INTEGER, PRIMARY KEY (user, id))",
      );
      db.run(
        "CREATE TABLE IF NOT EXISTS request (user TEXT NOT NULL, id TEXT NOT NULL, chat TEXT NOT NULL, kind TEXT NOT NULL, asked TEXT NOT NULL, played INTEGER NOT NULL DEFAULT 0, message TEXT, turn TEXT, at INTEGER NOT NULL, PRIMARY KEY (user, id))",
      );
      db.run(
        "INSERT INTO approval (user, id, chat, agent, call, tool, lane, args, asked, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [USER, "app-1", CHAT, "author", "c-1", "world_edit", "confirm", "{}", 1_000, "waiting"],
      );
      db.run(
        "INSERT INTO request (user, id, chat, kind, asked, played, turn, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [USER, "req-1", CHAT, "panel", JSON.stringify({ action: "walk" }), 0, null, 2_000],
      );
      db.run(
        "INSERT INTO change (user, chat, turn, ord, lane, op, value, applied, reports, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [USER, CHAT, "", 99, "engine", "set", "{}", 0, JSON.stringify([{ code: "bad_field" }]), 3_000],
      );
    });

    const refused = (await callRoute(r.parts, {
      params: { chat: CHAT, part: "refused" },
      query: {},
      user: USER,
    })) as { value: GmView["refused"] };
    expect(refused.value).toHaveLength(1);
    expect(refused.value[0]!.reason).toBe("set: bad_field");

    const held = (await callRoute(r.parts, {
      params: { chat: CHAT, part: "held" },
      query: {},
      user: USER,
    })) as unknown as { value: GmView["held"] };
    expect(held.value).toEqual([
      { id: "app-1", kind: "approval", lines: ["world_edit (confirm)"], waitsOn: "page" },
      { id: "req-1", kind: "panel", lines: ["walk"], waitsOn: "engine" },
    ]);

    const outline = (await callRoute(r.parts, {
      params: { chat: CHAT, part: "outline" },
      query: {},
      user: USER,
    })) as { value: { part: string; count: number }[] };
    expect(outline.value.find((o) => o.part === "refused")?.count).toBe(1);
    expect(outline.value.find((o) => o.part === "held")?.count).toBe(2);
  });

  test("gm/things omits pick by default, supports includePicks=true, and exposes dedicated /gm/things/picks", async () => {
    const r = await gmRig();
    const lean = (await callRoute(r.things, {
      params: { chat: CHAT },
      query: {},
      user: USER,
    })) as { list: Record<string, unknown>; here: unknown };
    expect(lean.list).toHaveProperty("rows");
    expect(lean.list).toHaveProperty("owners");
    expect(lean.list).not.toHaveProperty("pick");

    const full = (await callRoute(r.things, {
      params: { chat: CHAT },
      query: { includePicks: "true" },
      user: USER,
    })) as { list: Record<string, unknown> };
    expect(full.list).toHaveProperty("pick");

    const picks = (await callRoute(r.picks, {
      params: { chat: CHAT },
      query: {},
      user: USER,
    })) as { pick: { where: unknown[]; parties: unknown[]; ceiling: number } };
    expect(picks.pick).toEqual(full.list.pick as typeof picks.pick);
    expect(picks.pick.where.length).toBeGreaterThan(0);
    expect(picks.pick.parties.length).toBeGreaterThan(0);
  });

  test("kept GM call bridge retires lre.gm whole() 16-route parallel fan-out", async () => {
    const { calls: gmCalls } = await import("../../src/ui/kept/calls/gm");
    let calls = 0;
    const ctx = {
      client: {
        call: async () => {
          calls++;
          throw new Error("should not call any route");
        },
      },
      looking: () => false,
      reality: () => null,
    } as unknown as CallContext;
    await expect(gmCalls.serve({ type: "lre.gm", chatId: CHAT }, ctx)).rejects.toBeInstanceOf(Refusal);
    expect(calls).toBe(0);
  });
});
