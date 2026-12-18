// The Migration page's data after a real run on the migration fixture: the run in brief and each chat's check and what was
// carried of it, the backup with its checksum and whether it is still there, what waits on the user with GUIDANCE.md first,
// the swap's steps, and going back's four steps with the previous build's permissions by name.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { openRpePostgres, type PgDb } from "../../src/app";
import { PREVIOUS_PERMISSIONS } from "../../src/migrate/going-back";
import { migrate } from "../../src/migrate/migrate";
import { chatOne, chatsOf, type MigrationPage, migrationPage } from "../../src/migrate/page";
import type { MigrationReport } from "../../src/migrate/report";
import { buildFixture, CHAT, PEOPLE, RUNTIME, STRAY, USER, type Fixture } from "./fixture";
import { pageInput } from "./look";
import { TREE as tree } from "./tree";

describe("the Migration page's data", () => {
  let fixture: Fixture;
  let data: string;
  let report: MigrationReport;

  const withDb = async <T>(read: (db: PgDb) => T | Promise<T>): Promise<T> => {
    const runtime = await openRpePostgres({ dataDir: data });
    try {
      return await read(runtime.db);
    } finally {
      await runtime.close();
    }
  };
  const page = async (): Promise<MigrationPage> => await withDb((db) => migrationPage(pageInput(db, fixture, data)));

  beforeAll(async () => {
    fixture = await buildFixture("operator");
    await rm(join(fixture.userFolder, STRAY));
    data = join(fixture.root, "rpe-data");
    const run = await migrate(fixture.sources, { data, env: fixture.named, tree, now: () => new Date("2026-11-14T09:00:00.000Z") });
    expect(run.ran).toBe(true);
    report = run.report;
  });

  afterAll(async () => {
    await fixture.remove();
  });

  test("holds the last run in brief, and each chat's check with what was carried of it", async () => {
    const p = await page();
    expect(p.run?.at).toBe(report.at);
    expect(chatsOf(report, new Map(), null).filter((c) => c.outcome !== null).map((c) => c.chat).sort()).toEqual((report.imports ?? []).map((c) => c.chatId).sort());
    const harness = await withDb((db) => chatOne({ db, user: USER }, report, new Map(), CHAT.harness, "run"));
    expect(harness).toMatchObject({ outcome: "imported", imported: 3, check: { matched: { head: true } } });
    expect(harness?.carried?.characters).toEqual([
      { name: PEOPLE.ada.name, files: ["core.md", "memory.md"] },
      { name: PEOPLE.bo.name, files: ["profile.md"] },
    ]);
    expect(harness?.carried?.notes).toEqual({ folder: "persistent-workspace", latest: 2, versions: 3, learned: 1 });
  });

  test("holds the backup with its checksum, and says when it is no longer there", async () => {
    expect((await page()).backup).toEqual({ path: report.backup?.path ?? "", bytes: report.backup?.bytes ?? 0, sha256: report.backup?.sha256 ?? "", present: true });
    await rm(report.backup?.path ?? "");
    expect((await page()).backup?.present).toBe(false);
  });

  test("lists what waits on the user, GUIDANCE.md first: each chat's paused question, staged change, chips and rollback, the filing", async () => {
    const waiting = (await page()).waiting;
    expect(waiting[0]).toEqual({ kind: "guidance", path: "imported/GUIDANCE.md", done: false });
    expect(waiting).toContainEqual({ kind: "paused", chat: CHAT.classic, questions: 1, answered: null, done: false });
    expect(waiting).toContainEqual({ kind: "staged", chat: CHAT.classic, staged: 1, done: false });
    expect(waiting).toContainEqual({ kind: "chat", chat: CHAT.classic, chips: 1, reviewCards: 1, rollback: false, done: false });
    expect(waiting).toContainEqual({ kind: "chat", chat: CHAT.agents, chips: 0, reviewCards: 0, rollback: true, done: false });
    expect(waiting).toContainEqual({ kind: "filing", chat: CHAT.harness, characters: 2, notes: true, done: false });
  });

  test("gives the swap's steps, the four steps of going back, the runtime's own install line among them, and the previous build's permissions by name", async () => {
    const p = await page();
    expect(p.swap).toHaveLength(4);
    const back = p.goingBack;
    expect(back.steps).toHaveLength(4);
    expect(back.steps[0]).toStartWith("1. Run rpe down:");
    expect(back.steps[3]).toContain(`up --name ${RUNTIME} --systemd`);
    expect(back.permissions).toEqual([...PREVIOUS_PERMISSIONS]);
    expect(back.steps[2]).toContain(PREVIOUS_PERMISSIONS.join(", "));
  });
});
