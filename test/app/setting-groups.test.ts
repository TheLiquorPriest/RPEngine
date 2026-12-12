// Where the Settings page shows a setting: what counts as a dead model call, how a failed call is made
// again, and what is done with a call its provider refused, are one group of their own, right after the
// other model-call settings, read top to bottom in that order; what is asked of the provider's prompt
// cache is a group of its own after them; the rest of `calls.` stays with the model calls. Going on with a
// turn that stopped is a group of its own among the turns and replies; how the parts of a reply written a
// part at a time are joined stays with the reply's settings. A standing session's own profile, each agent's jobs, and what a session is
// given of what is new are groups of their own.

import { expect, test } from "bun:test";
import { SETTINGS as RPH_SETTINGS } from "rp-harness/helpers";
import { groupOf, keyFor, setFor, settingOfKey } from "../../src/app/setting-list";
import { CAST_SETTINGS } from "../../src/cast";

const REFUSAL = ["calls.refusalRetries", "calls.refusalFallback"];
const RETRY = ["calls.silentAfterSeconds", "calls.unansweredAfterSeconds", "calls.retries", "calls.retryWaitSeconds", "calls.retryWaitGrowth", "calls.maxRetryWaitSeconds", "calls.retryWaitAsAsked", "calls.retryOn.connection", "calls.retryOn.timeout", "calls.retryOn.overloaded", "calls.retryOn.server", "calls.retryOn.other", ...REFUSAL];
const CACHE = ["calls.cacheRetention", "calls.cacheFront", "calls.cacheWarm", "calls.cacheWarmMarginSeconds", "calls.cacheWarmMinSavingUsd", "calls.cacheWarmWhen"];

test("what is done with a refused call is shown with how a failed call is made again", () => {
  for (const key of REFUSAL) expect(groupOf({ key, perConnection: false })).toMatchObject({ section: "Connections and model calls", group: "When a call to the model fails" });
});

test("going on with a turn that stopped is a group of its own among the turns and replies, and the join of a reply's parts is with the reply", () => {
  const resume = RPH_SETTINGS.filter((def) => def.key.startsWith("resume.")).map((def) => def.key);
  expect(resume.sort()).toEqual(["resume.fromRebuilt", "resume.keepHours", "resume.turns"]);
  for (const key of resume) expect(groupOf({ key, perConnection: false })).toMatchObject({ section: "Turns and replies", group: "Going on with a turn that stopped" });
  expect(groupOf({ key: "reply.partsJoin", perConnection: false })).toMatchObject({ section: "Turns and replies", group: "The reply" });
});

test("how a failed call is made again is one group of its own, and the prompt cache another, beside the other model-call settings", () => {
  const listed = RPH_SETTINGS.filter((def) => def.key.startsWith("calls."));
  // In the page's order, the registry's: the dead call first, then how it is made again.
  expect(listed.filter((def) => groupOf(def).group === "When a call to the model fails").map((def) => def.key)).toEqual(RETRY);
  expect(listed.filter((def) => groupOf(def).group === "The provider's prompt cache").map((def) => def.key).sort()).toEqual([...CACHE].sort());
  for (const def of listed) {
    const { section, group } = groupOf(def);
    expect({ key: def.key, section, group }).toEqual({ key: def.key, section: "Connections and model calls", group: RETRY.includes(def.key) ? "When a call to the model fails" : CACHE.includes(def.key) ? "The provider's prompt cache" : "Model calls" });
  }
  const other = listed.find((def) => !RETRY.includes(def.key) && !CACHE.includes(def.key));
  if (other === undefined) throw new Error("no other model-call setting");
  const calls = groupOf(other);
  const retry = groupOf({ key: "calls.retries", perConnection: false });
  const cache = groupOf({ key: "calls.cacheFront", perConnection: false });
  const throttles = groupOf({ key: "throttles.atOnce", perConnection: false });
  expect(calls.order < retry.order && retry.order < cache.order && cache.order < throttles.order).toBe(true);
});

test("a standing session's own profile is set for one session at a time, by its key, and shown as a group of its own; each agent's jobs, and what a session is given of what is new, are groups of their own", () => {
  const standing = RPH_SETTINGS.find((def) => def.key === "standing.<key>.profile");
  if (standing === undefined) throw new Error("RPH lists no standing.<key>.profile");
  expect(setFor(standing)).toBe("standing");
  expect(groupOf(standing)).toMatchObject({ section: "Agents", group: "A session's own profile" });
  // A session's key holds a colon, and is read whole between the key's literal parts.
  expect(settingOfKey([standing], "standing.character:c-12.profile")).toEqual({ def: standing, name: "character:c-12" });
  expect(keyFor(standing, "ensemble:the-mill")).toBe("standing.ensemble:the-mill.profile");
  for (const key of ["agents.<definition>.jobs.profile", "agents.<definition>.jobs.atOnce"]) expect(groupOf({ key, perConnection: false })).toMatchObject({ section: "Agents", group: "Jobs, for each agent" });
  const given = ["briefing.sessionSinceTokens", "cast.newlyPerceivedTokens", "cast.mindTokens"].map((key) => groupOf({ key, perConnection: false }));
  expect(given[0]).toEqual(given[1]);
  expect(given[2]).toEqual(given[1]);
  expect(given[0]).toMatchObject({ section: "Story and characters", group: "What a session is given of what is new" });
  // Within the group the registry's order holds: what is on a character's mind comes directly after what it perceived.
  const keys = CAST_SETTINGS.map((def) => def.key);
  expect(keys.indexOf("cast.mindTokens")).toBe(keys.indexOf("cast.newlyPerceivedTokens") + 1);
});
