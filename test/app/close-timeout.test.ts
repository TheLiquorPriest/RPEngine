// Bounded shutdown in `app.close()`: if an area's `stopping` hook never resolves, `app.close({ stopTimeoutMs })`
// logs a warning naming the area after the timeout and proceeds cleanly to stop the server and close the database.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Area } from "../../src/app";
import { type Bed, makeBed } from "./helpers";

describe("app.close() bounded stopping hook timeout", () => {
  let bed: Bed;

  beforeEach(async () => {
    bed = await makeBed();
  });

  afterEach(async () => {
    await bed.remove();
  });

  test("proceeds promptly to stop the server and close the db when an area's stopping hook never resolves", async () => {
    const seen: string[] = [];
    const first: Area = {
      name: "first-clean",
      stopping() {
        seen.push("first-clean");
      },
    };
    const hung: Area = {
      name: "hung-area",
      stopping() {
        seen.push("hung-area");
        return new Promise<void>(() => undefined);
      },
    };
    const app = await bed.open({ areas: [first, hung] });
    const { url } = await app.start();
    expect((await fetch(`${url}/api/v1/status`)).status).toBe(200);

    const startedAt = Date.now();
    await app.close({ stopTimeoutMs: 50 });
    const elapsedMs = Date.now() - startedAt;

    expect(elapsedMs).toBeLessThan(2_000);
    // Reverse order: `hung-area` timed out after 50 ms, then `first-clean` still ran!
    expect(seen).toEqual(["hung-area", "first-clean"]);
    // Warning logged naming the hung area.
    expect(bed.logs.some((line) => line.includes("warn") && line.includes('"area":"hung-area"'))).toBe(true);
    // Server stopped and database closed cleanly.
    expect(app.listening()).toBeNull();
    await expect(fetch(`${url}/api/v1/status`)).rejects.toThrow();
    expect(() => app.db.query("SELECT 1").get()).toThrow();
  });
});
