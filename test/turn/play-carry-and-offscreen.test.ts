// §4.75. The settings controlling how tables play off stage.

import { describe, expect, test } from "bun:test";
import { COMPANY_SETTING_DEFS } from "../../src/company/settings";

describe("4.75 (c): life off stage as the director's (offscreen.atOnce, jobBound, offscreen:due, path-leave stop)", () => {
  test("offscreen.atOnce and §4.2 reworded dial descriptions match the spec verbatim", () => {
    expect(COMPANY_SETTING_DEFS.atOnce).toMatchObject({
      key: "offscreen.atOnce",
      default: 1,
      takes: { type: "whole", least: 1 },
      name: "Tables off stage at once",
      about: "How many tables off stage play at the same time; one more waits for a place. Each counts among the jobs as well (jobs.atOnce).",
    });
    expect(COMPANY_SETTING_DEFS.on.about).toBe(
      "Whether the people of the story who are out of the scene go on living while it goes on: after each reply the director looks at who is due, and their time is played at a table off stage, told, or left to the world's own step, as the dials below say. Off: nobody is played off stage, and the director is told so.",
    );
    expect(COMPANY_SETTING_DEFS.together.about).toContain(
      "played (their own sessions play the span with them, at a table off stage that the director starts as a job), told (the Co-writer settles it in a few lines and the keeper records what each perceived), engine (the world's own step alone: routines move them) or off (nothing)",
    );
    expect(COMPANY_SETTING_DEFS.world.about).toBe(
      "Whether the GM, as it moves the clock, passes the time with the engine's world step, which moves everyone with a routine and runs the world's processes and rules for the span (engine), or not (off).",
    );
  });
});
