// What RPE marks as adding to what a session was handed before (RPH's `ContextBlock.adds`): the company's views of what is new since
// (`world:since`, `story:since`, `turn:since`, `chat:since`) and a cast view whose list holds `perceived-since`, alone or among others, and
// nothing else, so that every other view stays a state that its newer copy replaces. Checked by the name alone, and at `attachments`,
// where a chat's agent and a job of no chat are each given the blocks of the views a host's area serves. Every name is invented.

import { expect, test } from "bun:test";
import type { AgentRef, AttachMoment, ContextBlock, RunScope } from "rp-harness/contract";
import { givesWhatIsNew, turnEvents } from "../../src/turn/events";
import type { EventsDeps } from "../../src/turn/events";

/** Each name the company gives for what is new since, and the cast's `perceived-since`, alone and among others, as a definition's `given:` writes them. */
const ADDING = ["world:since", "story:since", "turn:since", "chat:since", "cast:self(perceived-since)", "cast:members(perceived-since)", "cast:self(perceived-since, mind)", "cast:Tamsin Reed(mind, perceived-since, outline)"];

/** Views that say how things stand, or are given for another purpose: a state, replaced by its newer copy. */
const STANDING = [
  "cast:self(take-in)",
  "cast:self(mind)",
  "cast:self(base, outline)",
  "cast:self(imported[perceived-since.md])",
  "cast:self(perceived-since-not)",
  "offscreen:due",
  "story:brief",
  "story:scene-digest",
  "index:known-to-self",
  "world:due",
  "world:scene(full)",
  "turn:result",
  "turn:reply(saved)",
  "world:since(full)",
  "perceived-since",
];

test("exactly the views of what is new since are named as adding: the company's four, and any cast view that lists perceived-since", () => {
  expect(ADDING.filter((ref) => !givesWhatIsNew(ref))).toEqual([]);
  expect(STANDING.filter((ref) => givesWhatIsNew(ref))).toEqual([]);
});

const AGENT: AgentRef = { id: "keeper-1", definition: "keeper", key: "keeper" };
const MOMENT: AttachMoment = { task: "Fixture task.", preview: true };

/** The turn events over views that give every name a text and nothing else, which `attachments` reaches nothing more of for these names. */
function events() {
  const deps = {
    views: async (_scope: unknown, _agent: unknown, ref: string) => `Fixture text of ${ref}.`,
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as unknown as EventsDeps;
  return turnEvents(deps);
}

const refs = (names: readonly string[]) => names.map((ref) => ({ ref, from: "definition" as const, own: false }));
const blocks = (names: readonly string[], adds: boolean): ContextBlock[] => names.map((name) => ({ name, text: `Fixture text of ${name}.`, ...(adds ? { adds: true as const } : {}) }));

test("a chat's agent is given each view of what is new since marked as adding, and every other view unmarked", async () => {
  const scope: RunScope = { user: "u-1", chat: "c-1", session: "s-1" };
  // The views RPE reads of its own (the story brief, the lore's index) reach for the store and the guidance, which this bed has none of: the names that need them are held by name above.
  const reached = ["cast:self(take-in)", "cast:self(mind)", "offscreen:due", "cast:self(imported[perceived-since.md])"];

  const given = await events().attachments(scope, AGENT, refs([...ADDING, ...reached]), MOMENT);

  expect(given).toStrictEqual([...blocks(ADDING, true), ...blocks(reached, false)]);
});

test("a job of no chat is given what a host's view gives by name, each view of what is new since marked as adding, and every other unmarked", async () => {
  const scope: RunScope = { user: "u-1", session: "s-1" };
  const names = [...ADDING, ...STANDING];

  const given = await events().attachments(scope, { id: "job-1", definition: "assistant" }, refs(names), MOMENT);

  expect(given).toStrictEqual([...blocks(ADDING, true), ...blocks(STANDING, false)]);
});
