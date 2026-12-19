// Every user-data table in PostgreSQL carries the `"user"` column (plan P14, Appendix B; R-9, R-179),
// Appendix B's names (`note_version`, `suggestion`) stand, and no road writes before the install names its user.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { asCommand, listSwitches, setSwitch } from "../../src/app/switches";
import { NO_OWNER } from "../../src/app/auth";
import { migrate, Migrations } from "../../src/app/migrations";
import { APP_MIGRATIONS } from "../../src/app/schema";
import { openTestPgDb } from "../helpers/pg-test";
import { type Bed, makeBed, OWNER } from "./helpers";

const SYSTEM_META_TABLES = new Set(["rpe_pg_migration_import", "rpe_pg_migration_table", "rpe_idx_meta"]);

describe("every table carries the user", () => {
  test("PostgreSQL schema holds no user-data table without a user column", async () => {
    const pg = await openTestPgDb();
    try {
      const migrations = new Migrations();
      migrations.add("app", APP_MIGRATIONS);
      await migrate(pg.db, migrations, { user: OWNER, version: "test", backups: null, now: () => 0 });
      const tables = [...(await pg.db.tableNames())].filter((t) => !SYSTEM_META_TABLES.has(t)).sort();
      expect(tables.length).toBeGreaterThan(120);
      const missing: string[] = [];
      for (const table of tables) {
        const cols = await pg.db.columnNames(table);
        if (!cols.has("user")) missing.push(table);
      }
      expect(missing).toEqual([]);
    } finally {
      await pg.close();
    }
  });

  test("Appendix B's names stand: `note_version` and `suggestion` exist and `tree_write` and `tree_suggestion` do not", async () => {
    const pg = await openTestPgDb();
    try {
      const tables = await pg.db.tableNames();
      expect(tables.has("note_version")).toBe(true);
      expect(tables.has("suggestion")).toBe(true);
      expect(tables.has("tree_write")).toBe(false);
      expect(tables.has("tree_suggestion")).toBe(false);
    } finally {
      await pg.close();
    }
  });

  test("`note_version` has the columns user, path, turn and text", async () => {
    const pg = await openTestPgDb();
    try {
      const cols = [...(await pg.db.columnNames("note_version"))];
      expect(cols).toEqual(expect.arrayContaining(["user", "path", "turn", "text"]));
    } finally {
      await pg.close();
    }
  });

  test("the migration runner given no user refuses before writing", async () => {
    for (const user of [null, ""]) {
      const pg = await openTestPgDb();
      try {
        const migrations = new Migrations();
        migrations.add("app", APP_MIGRATIONS);
        await expect(migrate(pg.db, migrations, { user, version: "test", backups: null, now: () => 0 })).rejects.toThrow(NO_OWNER);
      } finally {
        await pg.close();
      }
    }
  });
});

describe("RPE opens for its user alone", () => {
  let bed: Bed;

  beforeEach(async () => {
    bed = await makeBed();
  });
  afterEach(async () => {
    await bed.remove();
  });

  test("a start with no user named leaves the data folder as it was and says what is missing", async () => {
    await expect(bed.open({ config: { lumiverse: { url: null, user: null } } })).rejects.toThrow(NO_OWNER);
    expect(existsSync(bed.paths.root)).toBe(false);
  });

  test("a switch turned on under one user is not on for another", async () => {
    const app = await bed.open();
    expect(await app.switches.state(app.auth.owner, { kind: "hook", name: "format", target: "fmt --write {file}" })).toBe("waiting");
    await app.writes.run((tx) => asCommand(tx, (inner) => setSwitch(inner, app.auth.owner, "format", "on", app.now())));
    expect((await listSwitches(app.db, app.auth.owner)).map((s) => `${s.name}:${s.state}`)).toEqual(["format:on"]);
    expect(await listSwitches(app.db, "user-other")).toEqual([]);
  });
});
