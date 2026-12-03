// The choices the composer's controls offer, read from the workflows in force for the chat as its agents are
// given them (`GET /api/v1/agents/workflows`): Depth offers each workflow that says when it fits (`when:`),
// by its name with that line, in the order the route lists them; Swipe offers the ways a swipe can be played,
// the `modes:` of the workflow `swipe` in force, each a name with a line saying what it is, in the order its
// header writes them. A workflow a user adds, or a mode his own copy lists, is offered with no change here,
// and no choice is named in code.

import { useEffect, useState } from "preact/hooks";
import type { WorkflowView } from "../../shared/api";
import type { RpeClient } from "../client";
import { replyOf } from "../client";

/** One choice: its name, as the ask carries it, and the line saying what it is. */
export interface Choice {
  name: string;
  about: string;
}

/** What each control offers: Depth's workflows and Swipe's modes. */
export interface Choices {
  depths: readonly Choice[];
  modes: readonly Choice[];
}

/** The workflow whose header's `modes:` the swipe control offers. */
export const SWIPE_WORKFLOW = "swipe";

const NONE: Choices = { depths: [], modes: [] };

/** The choices the workflows in force give: each with `when:` for Depth; the `modes:` of the workflow `swipe` for Swipe (a map of a mode's name to its line). */
export function choicesOf(workflows: readonly Pick<WorkflowView, "name" | "when" | "header">[]): Choices {
  const depths = workflows.flatMap((w) => (w.when === undefined || w.when.trim() === "" ? [] : [{ name: w.name, about: w.when }]));
  const modes = workflows.find((w) => w.name === SWIPE_WORKFLOW)?.header.modes;
  return {
    depths,
    modes: modes !== null && typeof modes === "object" && !Array.isArray(modes) ? Object.entries(modes).flatMap(([name, about]) => (typeof about === "string" ? [{ name, about }] : [])) : [],
  };
}

/** The choices in force for `chat`, read when the controls mount and again when the chat changes; none until they are read, or where they cannot be. */
export function useChoices(client: Pick<RpeClient, "call">, chat: string): Choices {
  const [choices, setChoices] = useState<Choices>(NONE);
  useEffect(() => {
    setChoices(NONE);
    let alive = true;
    client.call("GET /api/v1/agents/workflows", {}, { query: { chat } }).then(
      (answer) => {
        if (alive) setChoices(choicesOf(replyOf(answer).workflows));
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [chat]);
  return choices;
}
