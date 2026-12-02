---
description: world_apply as the model is told it - what the tool does, its operations by name, and the guide that holds each operation's arguments.
doing: recording what changed in the world
arguments:
  operations.for: "pay: what it was for. pass_time: how long, in words."
  operations.source: "Where it comes from (horizon takes none). lore, message and roll cite an entry, message or roll by id; an invention cites its gap_check and consent."
---
Applies operations to the world's recorded state in order, each on the state the ones before it left; a later one may name what an earlier one made. It answers with what each one wrote and under which ids, what changed, and what does not add up. A name that is not there, or a value that is none of the choices, answers the whole call with what would work and records nothing.

The operations, each named by op: move, place, give, wear, store, pay, pass_time, set, fact, quest, relate, spawn, horizon, act.

Before an operation you have not made, read the guide (tool_search with guide "world_apply"): each operation, the arguments it takes and what they mean, and a worked call.
