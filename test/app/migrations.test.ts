// PostgreSQL migrations (plan §4.6, Appendix B, 4.1.1.3 W2): each runs once, area by area in
// order and by version within an area; one that fails rolls back atomically and stops nothing
// after it from leaving partial state; a database brought further by a newer build is refused, as
// is a migration numbered below one that already ran.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { App, Area, Migration } from "../../src/app";
import { MigrationError } from "../../src/app";
import { APP_MIGRATIONS } from "../../src/app/schema";
import { type Bed, makeBed } from "./helpers";

const APP_STEPS = APP_MIGRATIONS.map((m) => `app ${m.version}`);

function noting(area: string, version: number): Migration {
  return { version, pgSql: `INSERT INTO ran (step) VALUES ('${area} ${version}');` };
}

const STORE_1: Migration = {
  version: 1,
  pgSql: "CREATE TABLE IF NOT EXISTS ran (n BIGSERIAL PRIMARY KEY, step TEXT NOT NULL); INSERT INTO ran (step) VALUES ('store 1');",
};
const STORE_2 = noting("store", 2);
const CAST_1 = noting("cast", 1);

function areas(store: Migration[], cast: Migration[]): Area[] {
  return [
    { name: "cast", tables: [{ area: "cast", migrations: cast }] },
    { name: "store", tables: [{ area: "store", migrations: store }] },
  ];
}

async function steps(app: App): Promise<string[]> {
  return (await app.db.all<{ step: string }>("SELECT step FROM ran ORDER BY n ASC")).map((r) => r.step);
}

async function recorded(app: App): Promise<string[]> {
  return (await app.db.all<{ area: string; version: number }>("SELECT area, version FROM migration ORDER BY at ASC, area ASC, version ASC")).map((r) => `${r.area} ${r.version}`);
}

describe("migrations on PostgreSQL", () => {
  let bed: Bed;

  beforeEach(async () => {
    bed = await makeBed();
  });

  afterEach(async () => {
    await bed.remove();
  });

  async function run(version: string, given: Area[]): Promise<App> {
    const app = await bed.open({ version, areas: given });
    const server = await app.start();
    expect((await fetch(`${server.url}/api/v1/status`)).status).toBe(200);
    return app;
  }

  test("run once each, area by area in the stated order, by version within an area", async () => {
    const first = await run("1.0.0", areas([STORE_1, STORE_2], [CAST_1]));
    expect(first.migrated.applied.map((m) => `${m.area} ${m.version}`)).toEqual([...APP_STEPS, "store 1", "store 2", "cast 1"]);
    expect(await steps(first)).toEqual(["store 1", "store 2", "cast 1"]);
    await first.close();

    const second = await run("1.0.0", areas([STORE_1, STORE_2], [CAST_1]));
    expect(second.migrated.applied).toEqual([]);
    expect(await steps(second)).toEqual(["store 1", "store 2", "cast 1"]);
    expect(await recorded(second)).toEqual(expect.arrayContaining([...APP_STEPS, "store 1", "store 2", "cast 1"]));
    await second.close();
  });

  test("one that fails rolls back atomically and runs nothing after it", async () => {
    const first = await run("1.0.0", areas([STORE_1, STORE_2], [CAST_1]));
    await first.close();
    const broken: Migration = {
      version: 3,
      name: "a broken one",
      pgSql: "CREATE TABLE extra (a BIGINT); INSERT INTO ran (step) VALUES ('store 3'); INSERT INTO nowhere VALUES (1);",
    };
    const failed = bed.open({ version: "1.1.0", areas: areas([STORE_1, STORE_2, broken], [CAST_1, noting("cast", 2)]) });
    await expect(failed).rejects.toThrow(MigrationError);
    await expect(failed).rejects.toThrow("The store migration 3 (a broken one) failed and was undone");

    const check = await run("1.0.0", areas([STORE_1, STORE_2], [CAST_1]));
    expect((await check.db.tableNames()).has("extra")).toBe(false);
    expect(await steps(check)).toEqual(["store 1", "store 2", "cast 1"]);
    await check.close();
  });

  test("a database a newer build brought further is refused, as is a migration numbered below one that ran", async () => {
    const first = await run("1.0.0", areas([STORE_1, STORE_2], []));
    await first.close();
    await expect(bed.open({ areas: areas([STORE_1], []) })).rejects.toThrow("brought up by a newer RPE");
    const second = await run("2.0.0", areas([STORE_1, STORE_2, noting("store", 4)], []));
    await second.close();
    await expect(bed.open({ version: "2.1.0", areas: areas([STORE_1, STORE_2, noting("store", 3), noting("store", 4)], []) })).rejects.toThrow("numbered below one that has already run");
  });
});
