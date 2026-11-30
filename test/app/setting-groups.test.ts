// Where the Settings page shows a setting: what counts as a dead model call, how a failed call is made
// again, and what is done with a call its provider refused, are one group of their own, right after the
// other model-call settings, read top to bottom in that order; what is asked of the provider's prompt
// cache is a group of its own after them; the rest of `calls.` stays with the model calls. Going on with a
// turn that stopped is a group of its own among the turns and replies; how the parts of a reply written a
// part at a time are joined stays with the reply's settings.

import { expect, test } from "bun:test";
import { SETTINGS as RPH_SETTINGS } from "rp-harness/helpers";
import { groupOf } from "../../src/app/setting-list";

const REFUSAL = ["calls.refusalRetries", "calls.refusalFallback"];
const RETRY = ["calls.silentAfterSeconds", "calls.unansweredAfterSeconds", "calls.retries", "calls.retryWaitSeconds", "calls.retryWaitGrowth", "calls.maxRetryWaitSeconds", "calls.retryWaitAsAsked", "calls.retryOn.connection", "calls.retryOn.timeout", "calls.retryOn.overloaded", "calls.retryOn.server", "calls.retryOn.other", ...REFUSAL];
const CACHE = ["calls.cacheRetention", "calls.cacheFront", "calls.cacheWarm", "calls.cacheWarmMarginSeconds"];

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
