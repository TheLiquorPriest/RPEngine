// PlanScenarios-2. Check shipped definition identities and the actor-addressed steps sent to the worker.

import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { definitionsOf, identify, ruling, stepsFor } from "../../../scripts/proof/rig/scripts";

const GUIDANCE = resolve(import.meta.dir, "..", "..", "..", "guidance");

test("every shipped agent is told by the opening words of its own definition, and a request that holds none or two is no agent's", () => {
  const definitions = definitionsOf(GUIDANCE);
  expect([...definitions.keys()]).toContain("author");
  expect([...definitions.keys()]).toContain("gm");
  const author = [{ role: "system", content: `before ${definitions.get("author")} after` }];
  expect(identify(author, definitions)).toEqual({ agent: "author" });
  expect(identify([{ role: "system", content: "nothing of theirs" }], definitions)).toHaveProperty("fault");
  const both = [{ role: "system", content: `${definitions.get("author")} ${definitions.get("gm")}` }];
  expect(identify(both, definitions)).toHaveProperty("fault");
});

test("the worker receives each actor's own steps in order, including explicit release", () => {
  const steps = stepsFor({ author: ruling("High tide."), gm: ["Two boats.", { actor: "narrator", text: "A bell." }] });
  expect(steps).toEqual([
    { actor: "author", calls: [{ name: "workflow", args: { name: "ruling" } }] },
    { actor: "author", calls: [{ name: "reply_edit", args: { text: "High tide." } }] },
    { actor: "author", calls: [{ name: "reply_release", args: {} }] },
    { actor: "author", text: "Closed." }, { actor: "gm", text: "Two boats." },
    { actor: "narrator", text: "A bell." },
  ]);
});
