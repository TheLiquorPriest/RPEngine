# Working on a story with an outside client

An owner can give an outside assistant a scoped connection through [MCP](MCP.md). Start by agreeing on the intended result. Looking up a passage, suggesting a continuity fix and applying a change are different jobs.

## Establish the point of view

- Confirm the world, branch, role and intended reader. If the writer wants a spoiler-safe answer, use that perspective throughout.
- Read the current tool list and each selected tool’s input schema. A Blueprint may supply different tools on another branch. Repeat discovery after a rule or permission change.
- Use a narrow search and the relevant turns. Keep the turn number, article slug or receipt ID with the observation so the writer can check it.

## Example — who heard the promise?

A writer wants to know whether someone outside a room could repeat a promise made inside. Where the client offers them, use the following tools.

| Tool | What to check |
|---|---|
| `chronicle_search` | Find the line in the selected branch. Search a distinctive phrase and check nearby results. |
| `chronicle_span` | Read the surrounding turns. Use `fromTurnSeq` and `toTurnSeq` to request a short span. Ask for receipts only when needed and allowed. |
| `world_graph_query` | Identify the relevant places and people. A shared location today may have changed since the promise. |
| `epistemic_query` | With a fact or receipt ID, check earshot, memories or how an account spread. Separate a muffled sound from recognition of the words. |
| `read_article` | Check the relevant Wiki article under the requested lens. Respect what that view leaves hidden. |

Give the writer a short answer with the supporting turn. If the records only establish that someone heard voices, describe that limit. Leave undiscovered facts open.

## Propose a change

Suppose the next chapter says the listener quoted the promise. Check whether they learned it later. If `canon_check` is available, check the proposed claim against protected unknowns. Show the passage and explain what the change would preserve. A corrected line of prose, a new Wiki fact and a change to a rule have different effects.

Use the smallest operation that fits the agreed change. Prefer a draft or preview for review. A **Draft-Only** result describes what would change. **Confirmed Writes** put the decision in the owner’s **Pending External Requests**. Keep the returned request ID. If the connection drops, check the decision and the current record before doing anything again.

## Report the result

Say which branch and turn you checked, what you found and which changes were proposed, approved, denied or applied. Verify applied work with a fresh read from the same perspective. Keep tokens, private directions and unrelated scenes out of the report.

For hands-on examples in Studio, see [recipes](RECIPES.md). For syntax and audience checks, see [macros](EXPRESSIONS.md).
