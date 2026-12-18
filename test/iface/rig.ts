// An invented world on the shipped packs, a store on its own database behind the application's
// write queue, and the engine's tools over the shipped guidance. Every name here is made up.

import { expect } from "bun:test";
import { join } from "node:path";
import type { HostTool, ToolCtx, ToolResult } from "../../src/shared/host-contracts";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { WriteQueue } from "../../src/app/database";
import type { PgDb } from "../../src/store/postgres";
import { hashJson } from "../../src/shared/hash";
import type { WorldDoc } from "../../src/shared/world";
import { createRegistry, type Registry } from "../../src/engine/registry-impl";
import { ALL_PACKS } from "../../src/packs/index";
import { PLACE_STORE_AREA } from "../../src/places/fold";
import { QUEST_STORE_AREA } from "../../src/quests";
import { STORY_STORE_AREA } from "../../src/story/fold";
import { BLANK_REVISION } from "../../src/store/blank";
import { openStore, type Store, type UserStore } from "../../src/store/store";
import type { TurnRow } from "../../src/store/types";
import { BESTIARY_SCHEMA, BESTIARY_TABLE, type DueList, type EngineDeps, engineTools, gridMoves, Lines, mapView, NO_WORDING, SHIPPED_GUIDANCE, shippedTexts, stateScan } from "../../src/iface/index";
import { openTestPgDb, type TestPgDatabase } from "../helpers/pg-test";
import { inventedWorld } from "../store/fixtures";

export const USER = "user-a";
export const CHAT = "chat-a";

let shared: Registry | null = null;
export function registry(): Registry {
  shared ??= createRegistry(ALL_PACKS);
  return shared;
}

/** The store tests' invented world (`test/store/fixtures.ts`), with money kept as accounts, a sheet value, and a bestiary of two rows. */
export function world(): WorldDoc {
  const w = inventedWorld();
  w.realism.levels.money = 2;
  w.entities.bram = { ...w.entities.bram, fields: { ...w.entities.bram?.fields, mood: "steady" } } as WorldDoc["entities"][string];
  w.tables[BESTIARY_TABLE] = {
    id: BESTIARY_TABLE,
    pack: "combat",
    schema: BESTIARY_SCHEMA,
    revision: "test",
    label: "Bestiary",
    columns: {},
    rows: {
      town_guard: { name: "Town guard", kind: "character", tier: "background", fields: { mood: "bored" }, carries: ["spear"], description: "A guard of the watch." },
      wolf: { name: "Grey wolf", kind: "character", tier: "background", fields: {}, carries: [] },
    },
  };
  return w;
}

/** What falls due, as the store would list it (`src/store/due.ts`): an arrival an hour into any span. */
export const DUE: DueList = {
  due: (_state, span, at, most) => {
    const all = [{ at: span.from + 60, kind: "arrival", where: at ?? "world", who: ["tam"], what: { arriving: "the carter from the far road" } }];
    return { items: all.slice(0, most), more: Math.max(0, all.length - most) };
  },
};

/** The ports the live turn always gives: what falls due, squares on maps and the maps themselves (the map's own words are the shipped lines, none here). */
export const PORTS = { due: DUE, grid: gridMoves(), map: mapView(NO_WORDING) };

export interface Rig {
  pg?: TestPgDatabase;
  store: Store;
  s: UserStore;
  writes: WriteQueue;
  turn: TurnRow;
  tools: Map<string, HostTool>;
  deps: EngineDeps;
  call(name: string, args: JsonObject, agent?: { id: string; definition: string; parent?: string }, permissions?: ToolCtx["permissions"]): Promise<ToolResult>;
  close?(): Promise<void>;
}

/** The tools on a chat of `doc`, or of the blank world a chat that names none plays (`"blank"`). */
export async function rig(more: Partial<EngineDeps> = {}, doc: WorldDoc | "blank" = world(), existingDb?: PgDb): Promise<Rig> {
  const revision = doc === "blank" ? BLANK_REVISION : hashJson(doc);
  const pg = existingDb === undefined ? await openTestPgDb() : undefined;
  const db = existingDb ?? pg!.db;
  const store = openStore({ db, registry: registry(), worlds: (r: string) => (doc !== "blank" && r === revision ? doc : undefined), areas: [STORY_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA] });
  const writes = new WriteQueue(db, 10);
  const s = store.user(USER);
  await writes.run(async () => {
    if (doc !== "blank") await s.putWorld(revision, doc);
    await s.createChat(doc === "blank" ? { id: CHAT } : { id: CHAT, world: doc.id, revision });
  });
  const turn = await writes.run(() => s.beginTurn({ chat: CHAT, kind: "new" }));
  const deps: EngineDeps = { store: s, env: store.env, writes, files: shippedTexts(), search: stateScan, ...PORTS, ...more };
  const tools = new Map((await engineTools(deps)).map((t) => [t.name, t]));
  const call = async (name: string, args: JsonObject, agent = { id: "gm-1", definition: "gm", parent: "author-1" }, permissions?: ToolCtx["permissions"]): Promise<ToolResult> => {
    const tool = tools.get(name);
    if (!tool) throw new Error(`no tool ${name}`);
    const ctx: ToolCtx = { scope: { user: USER, chat: CHAT, session: "s-1", turn: turn.id }, agent, run: "run-1", callId: `call-${Math.random()}`, signal: new AbortController().signal, right: "yes", onUpdate: () => undefined, ...(permissions === undefined ? {} : { permissions }) };
    return tool.run(args, ctx);
  };
  return {
    ...(pg !== undefined ? { pg } : {}),
    store,
    s,
    writes,
    turn,
    tools,
    deps,
    call,
    async close() {
      await writes.close();
      await pg?.close();
    },
  };
}

/** The data part of an answer: its first part that is JSON. */
export function dataOf(r: ToolResult): JsonObject {
  for (const part of r.content) {
    if (part.type !== "text") continue;
    try {
      const v = JSON.parse(part.text) as unknown;
      if (typeof v === "object" && v !== null && !Array.isArray(v)) return v as JsonObject;
    } catch {
      // Not data: a line.
    }
  }
  throw new Error(`no data in ${JSON.stringify(r.content)}`);
}

export function texts(r: ToolResult): string[] {
  return r.content.flatMap((p) => (p.type === "text" ? [p.text] : []));
}

const answerPatterns = Lines.parse(await Bun.file(join(SHIPPED_GUIDANCE, ".prompts", "engine-answers.md")).text(), "engine-answers").patterns();

/** Every part of an answer is data (JSON or the store's tree) or a line of the answers' file, and every report a line. */
export function wordsFromFiles(r: ToolResult): void {
  const kinds = (r.details as { parts?: string[] } | undefined)?.parts ?? [];
  texts(r).forEach((text, i) => {
    if (kinds[i] === "data" || kinds[i] === "tree") return;
    expect(answerPatterns.some((p) => p.test(text))).toBe(true);
  });
  for (const rep of r.reports ?? []) expect(answerPatterns.some((p) => p.test(rep))).toBe(true);
}

/** The answer says `words` in its text and reports nothing, so a closing call that came back so ends the turn. */
export function saidNotReported(r: ToolResult, words: string): void {
  expect(r.reports).toBeUndefined();
  expect(texts(r).some((x) => x.includes(words))).toBe(true);
}
