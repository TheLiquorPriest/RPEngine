// §4.73. Understudy and objection settings, carry, cast presses and their Assistant tools.

import { spyOn, afterEach, describe, expect, test } from "bun:test";
import { h } from "preact";
import { addCharacter, bindSource, castingItemId, writeCast } from "../../src/cast/record";
import type { CastPressesReply } from "../../src/shared/api";
import { CastPressesSection } from "../../src/ui/pages/cast";
import { dataOf, TALK_OF_CHAT, talkOffer } from "../assistant/talk";
import { expand, textOf } from "../ui/vnodes";
import type { ToolResult } from "../../src/shared/host-contracts";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { readConfig } from "../../src/app/config-read";
import { groupOf } from "../../src/app/setting-list";
import {
  CAST_OBJECTIONS,
  CAST_PLAYER_MIND,
  CAST_SETTINGS,
  CAST_UNDERSTUDY,
  objectionsOf,
  playerMindOf,
  understudyOf,
} from "../../src/cast";
import { CHAT, USER, openTurnBed, type TurnBed } from "../turn/bed";

const beds: TurnBed[] = [];
// The mounted service has a 20-second shutdown window before the bed drops its database.
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
}, 30_000);

describe("1. cast.understudy, cast.objections, and cast.playerMind carry (§4.2, 4.73 (a) & (d))", () => {
  test("cast.understudy and cast.objections are declared with exact §4.2 defaults/choices/groups; cast.playerMind is retired", () => {
    expect(CAST_UNDERSTUDY.key).toBe("cast.understudy");
    expect(CAST_UNDERSTUDY.default).toBe("spirit");
    expect(CAST_UNDERSTUDY.takes).toEqual({ type: "oneOf", values: ["off", "mind", "spirit", "free"] });
    expect(CAST_UNDERSTUDY.name).toBe("Your character's understudy");
    expect(groupOf(CAST_UNDERSTUDY)).toMatchObject({ section: "Story and characters", group: "Your character's understudy" });

    expect(CAST_OBJECTIONS.key).toBe("cast.objections");
    expect(CAST_OBJECTIONS.default).toBe("kept");
    expect(CAST_OBJECTIONS.takes).toEqual({ type: "oneOf", values: ["kept", "ask", "revise"] });
    expect(CAST_OBJECTIONS.name).toBe("When a person says it is not what they would have done");
    expect(groupOf(CAST_OBJECTIONS)).toMatchObject({ section: "Story and characters", group: "Characters and their memories" });

    // cast.playerMind is retired from CAST_SETTINGS UI registry.
    expect(CAST_SETTINGS.some((s) => s.key === "cast.understudy")).toBe(true);
    expect(CAST_SETTINGS.some((s) => s.key === "cast.objections")).toBe(true);
    expect(CAST_SETTINGS.some((s) => s.key === "cast.playerMind")).toBe(false);
  });

  test("cast.playerMind carry semantics: unconfigured -> spirit, explicit true -> spirit, explicit false -> off, explicit cast.understudy wins, chat beats global", () => {
    const defs = [CAST_UNDERSTUDY, CAST_PLAYER_MIND, CAST_OBJECTIONS];

    // 1. Neither set (shipped defaults only) -> spirit
    const unconfigured = readConfig([{ level: "shipped", file: "RPE-global.yml", text: "" }], null, defs);
    expect(understudyOf(unconfigured)).toBe("spirit");
    expect(playerMindOf(unconfigured)).toBe(true);
    expect(objectionsOf(unconfigured)).toBe("kept");

    // 2. Explicit cast.playerMind: true (and cast.understudy unset) -> spirit
    const legacyOn = readConfig(
      [
        { level: "shipped", file: "RPE-global.yml", text: "" },
        { level: "global", file: "user.yml", text: "cast:\n  playerMind: true\n" },
      ],
      null,
      defs,
    );
    expect(understudyOf(legacyOn)).toBe("spirit");
    expect(playerMindOf(legacyOn)).toBe(true);

    // 3. Explicit cast.playerMind: false (and cast.understudy unset) -> off
    const legacyOff = readConfig(
      [
        { level: "shipped", file: "RPE-global.yml", text: "" },
        { level: "chat", file: "chat.yml", text: "cast:\n  playerMind: false\n" },
      ],
      null,
      defs,
    );
    expect(understudyOf(legacyOff)).toBe("off");
    expect(playerMindOf(legacyOff)).toBe(false);

    // 4. Explicit cast.understudy at chat level overrides global cast.playerMind: false and global cast.understudy: off
    const chatWins = readConfig(
      [
        { level: "shipped", file: "RPE-global.yml", text: "" },
        { level: "global", file: "user.yml", text: "cast:\n  playerMind: false\n  understudy: off\n" },
        { level: "chat", file: "chat.yml", text: "cast:\n  understudy: mind\n" },
      ],
      null,
      defs,
    );
    expect(understudyOf(chatWins)).toBe("mind");
    expect(playerMindOf(chatWins)).toBe(true);
  });

  test("GET /api/v1/settings hides cast.playerMind, carries explicit cast.playerMind: false to off, and emits the §4.2 warning", async () => {
    const b = await openTurnBed({
      answers: [],
      global: "cast:\n  playerMind: false\n",
    });
    beds.push(b);

    const res = await b.page<{
      settings: { key: string; value: JsonValue }[];
      unread: { key: string; message: string }[];
    }>("GET", `/api/v1/settings?chat=${encodeURIComponent(CHAT)}`);
    expect(res.status).toBe(200);

    expect(res.body.settings.some((s) => s.key === "cast.playerMind")).toBe(false);
    const understudy = res.body.settings.find((s) => s.key === "cast.understudy");
    expect(understudy?.value).toBe("off");
    const objections = res.body.settings.find((s) => s.key === "cast.objections");
    expect(objections?.value).toBe("kept");

    expect(
      res.body.unread.some(
        (u) =>
          u.key === "cast.playerMind" &&
          u.message === "Your character's mind is kept by their understudy now: set cast.understudy.",
      ),
    ).toBe(true);
  });
});

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstData(result: ToolResult | undefined): JsonObject {
  const first = dataOf(result)[0];
  if (!isObject(first)) throw new Error(`Expected JSON data part, got: ${JSON.stringify(result)}`);
  return first;
}

describe("4. The three presses of the Cast page & Assistant tools (cast_weigh, cast_known, cast_prepare) (4.73 (e))", () => {
  test("previews, CastPressesSection UI, routes, Assistant tools, ensemble grouping, jobs listed with work owed, and Prepare hiding once lived or off", async () => {
    const b = await openTurnBed({
      contextWindow: 200_000,
      global: "cast:\n  understudy: spirit\n",
      off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
      answers: ["Done."],
    });
    beds.push(b);

    // Ensure chat exists in store and seed:
    // - Ash Reed (user character, principal, has lived NOTHING yet)
    // - Wren Hale (principal)
    // - Ada & Tomas (supporting, both in ensemble group "Dock Watch")
    const seeded = await b.app.writes.run(async (db) => {
      const now = Date.now();
      await b.turns.store.user(USER).createChat({ id: CHAT, started: now });
      const ash = await addCharacter(db, USER, CHAT, "Ash Reed", now);
      await bindSource(db, USER, ash.id, { kind: "persona", ref: "persona-ash", defines: "player character" }, now + 1);
      const wren = await addCharacter(db, USER, CHAT, "Wren Hale", now + 2);
      const ada = await addCharacter(db, USER, CHAT, "Ada Moss", now + 3);
      const tomas = await addCharacter(db, USER, CHAT, "Tomas Pike", now + 4);
      await writeCast(
        b.turns.store,
        { user: USER, turn: null, chat: CHAT, by: "player", agent: null, job: null, at: null, now: now + 5 },
        [
          { character: ash.id, part: "casting", item: castingItemId(ash.id), value: { as: "principal", pinned: false } },
          { character: wren.id, part: "casting", item: castingItemId(wren.id), value: { as: "principal", pinned: false } },
          { character: ada.id, part: "casting", item: castingItemId(ada.id), value: { as: "supporting", group: "Dock Watch", pinned: false } },
          { character: tomas.id, part: "casting", item: castingItemId(tomas.id), value: { as: "supporting", group: "Dock Watch", pinned: false } },
        ],
      );
      return { ash, wren, ada, tomas };
    }, "seed cast for presses");

    // 1. GET cast-presses preview: 3 weigh jobs (Ash + Wren + 1 Dock Watch ensemble), Prepare shown (hasLived === false).
    const preview1 = await b.page<CastPressesReply>("GET", `/api/v1/chats/${CHAT}/jobs/cast-presses`);
    expect(preview1.status).toBe(200);
    expect(preview1.body.weigh.jobs).toBe(3);
    expect(preview1.body.weigh.preview).toBe(
      "Each person's own session goes over its plans and wants: it keeps each with its reason, or drops it with a word of why. 3 jobs, one for each person.",
    );
    expect(preview1.body.known.preview).toBe(
      "The keeper goes over what each person is recorded as knowing against what they have since lived, and ends or rewrites what no longer holds. One job, one person at a time.",
    );
    expect(preview1.body.prepare.shown).toBe(true);
    expect(preview1.body.prepare.hasLived).toBe(false);
    expect(preview1.body.prepare.preview).toBe(
      "Your character's session takes in the persona and what your character has said and done in this chat, as its own. It takes in nothing it already holds.",
    );

    // CastPressesSection renders all three presses and their exact §5.4 preview texts.
    const rendered1 = textOf(expand(h(CastPressesSection, { presses: preview1.body, pressState: null })));
    expect(rendered1).toContain("Weigh what is carried");
    expect(rendered1).toContain("Go over what is known");
    expect(rendered1).toContain("Prepare the understudy");
    expect(rendered1).toContain(preview1.body.weigh.preview);
    expect(rendered1).toContain(preview1.body.known.preview);
    expect(rendered1).toContain(preview1.body.prepare.preview);

    // 2. Press Prepare the understudy FIRST (while Ash has lived nothing): starts 1 character job (`for: "prepare"`).
    const prepareRes = await b.page<{ started: boolean; job: { id: string; agent: string; for?: string; brief: string } | null; why: string | null }>(
      "POST",
      `/api/v1/chats/${CHAT}/jobs/prepare`,
    );
    expect(prepareRes.status).toBe(200);
    expect(prepareRes.body.started).toBe(true);
    expect(prepareRes.body.job?.agent).toBe("character");
    expect(prepareRes.body.job?.for).toBe("prepare");
    expect(prepareRes.body.job?.brief).toContain("understudy");

    // 3. Press Weigh what is carried via route: starts 3 jobs (`for: "weigh"`), grouping Ada & Tomas into 1 ensemble job!
    const admitted = spyOn(b.turns.harness.jobs, "start");
    const weighRes = await b.page<{ jobs: { character: string; job: { id: string; agent: string; for?: string; brief: string } }[]; refused: unknown[] }>(
      "POST",
      `/api/v1/chats/${CHAT}/jobs/weigh`,
      { all: true },
    );
    const ensemble = admitted.mock.calls.find(([, job]) => job.agent === "ensemble")?.[1];
    admitted.mockRestore();
    expect(ensemble?.memberIds).toEqual([seeded.ada.id, seeded.tomas.id]);
    expect(weighRes.status).toBe(200);
    expect(weighRes.body.jobs).toHaveLength(3);
    expect(weighRes.body.jobs.every((j) => j.job.for === "weigh")).toBe(true);
    const ensembleJob = weighRes.body.jobs.find((j) => j.job.agent === "ensemble");
    expect(ensembleJob).toBeDefined();
    expect(ensembleJob?.job.brief).toContain("Ada Moss");
    expect(ensembleJob?.job.brief).toContain("Tomas Pike");

    // 4. Press Go over what is known via route: starts 1 keeper job (`for: "known"`).
    const knownRes = await b.page<{ job: { id: string; agent: string; for?: string; brief: string }; characters: string[] }>(
      "POST",
      `/api/v1/chats/${CHAT}/jobs/known`,
      { all: true },
    );
    expect(knownRes.status).toBe(200);
    expect(knownRes.body.job.agent).toBe("keeper");
    expect(knownRes.body.job.for).toBe("known");
    expect(knownRes.body.job.brief).toContain("what people are recorded as knowing");

    // The second press for Wren is eligible only after her first weigh job finishes.
    const firstWeigh = weighRes.body.jobs.find((started) => started.character === seeded.wren.name)!;
    const finished = await b.until("Wren's first weigh job to end", async () => {
      const job = await b.turns.harness.jobs.get(USER, firstWeigh.job.id);
      return job?.ended === undefined ? undefined : job;
    });
    expect(finished.state).toBe("done");

    // 5. All started Cast press jobs appear listed with the work owed on GET cast-presses.
    const preview2 = await b.page<CastPressesReply>("GET", `/api/v1/chats/${CHAT}/jobs/cast-presses`);
    expect(preview2.status).toBe(200);
    const listedIds = new Set(preview2.body.jobs.map((j) => j.id));
    for (const started of weighRes.body.jobs) expect(listedIds.has(started.job.id)).toBe(true);
    expect(listedIds.has(knownRes.body.job.id)).toBe(true);
    expect(listedIds.has(prepareRes.body.job!.id)).toBe(true);

    // 6. Once Ash has lived something (a memory / stretch), Prepare the understudy is hidden and refuses cleanly.
    await b.app.writes.run(async () => {
      await writeCast(
        b.turns.store,
        { user: USER, turn: null, chat: CHAT, by: "character", agent: null, job: null, at: null, now: Date.now() },
        [{ character: seeded.ash.id, part: "memory", item: null, value: { what: "Arrived at the harbor at dusk." } }],
      );
    }, "record lived memory for Ash");

    const previewAfterLived = await b.page<CastPressesReply>("GET", `/api/v1/chats/${CHAT}/jobs/cast-presses`);
    expect(previewAfterLived.body.prepare.hasLived).toBe(true);
    expect(previewAfterLived.body.prepare.shown).toBe(false);

    const renderedHidden = textOf(expand(h(CastPressesSection, { presses: previewAfterLived.body, pressState: null })));
    expect(renderedHidden).toContain("Weigh what is carried");
    expect(renderedHidden).toContain("Go over what is known");
    expect(renderedHidden).not.toContain("Prepare the understudy");

    const prepareRefused = await b.page<{ started: boolean; job: null; why: string }>("POST", `/api/v1/chats/${CHAT}/jobs/prepare`);
    expect(prepareRefused.status).toBe(200);
    expect(prepareRefused.body.started).toBe(false);
    expect(prepareRefused.body.job).toBeNull();
    expect(prepareRefused.body.why).toContain("already lived");

    // 7. Assistant tools `cast_weigh`, `cast_known`, `cast_prepare` work end-to-end.
    const offer = await talkOffer(b, TALK_OF_CHAT);
    expect(offer.names).toContain("cast_weigh");
    expect(offer.names).toContain("cast_known");
    expect(offer.names).toContain("cast_prepare");

    const weighTool = await offer.call("cast_weigh", { characters: ["Wren Hale"] });
    const weighData = firstData(weighTool);
    expect(Array.isArray(weighData.started)).toBe(true);
    expect((weighData.started as unknown[]).length).toBe(1);

    const knownTool = await offer.call("cast_known", { characters: ["Wren Hale"] });
    const knownData = firstData(knownTool);
    expect((knownData.job as JsonObject).agent).toBe("keeper");

    // cast_prepare refuses cleanly when Ash has already lived something.
    const prepareToolLived = await offer.call("cast_prepare", {});
    const prepareLivedData = firstData(prepareToolLived);
    expect(prepareLivedData.started).toBe(false);
    expect(String(prepareLivedData.why)).toContain("already lived");

    // 8. At cast.understudy === "off", cast_prepare answers that the understudy is off and starts nothing.
    const setOff = await b.page("PUT", "/api/v1/settings", { key: "cast.understudy", level: "chat", chat: CHAT, value: "off" });
    expect(setOff.status).toBe(200);
    const previewOff = await b.page<CastPressesReply>("GET", `/api/v1/chats/${CHAT}/jobs/cast-presses`);
    expect(previewOff.body.prepare.shown).toBe(false);
    expect(previewOff.body.prepare.understudy).toBe("off");
    const prepareToolOff = await offer.call("cast_prepare", {});
    const prepareOffData = firstData(prepareToolOff);
    expect(prepareOffData.started).toBe(false);
    expect(String(prepareOffData.why)).toContain("off");
  }, 60_000);
});
