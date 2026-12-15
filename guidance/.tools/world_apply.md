---
description: world_apply as the model is told it - what the tool does, its operations by name, and the guide that holds each operation's arguments.
doing: recording what changed in the world
arguments:
  operations.keep: "For merge, the exact id of the item record to keep."
  operations.drop: "For merge, the exact id of the other record of that same item."
  operations.expected: "For merge, copy the review value from the finding or the trial. Confirmation requires it. Review the pair again if it has changed."
  operations.for: "pay: what it was for. pass_time: how long, in words."
  operations.source: "Where it comes from (horizon takes none). lore, message and roll cite an entry, message or roll by id."
  operations.near: "true, on an operation that makes something (spawn, place, stage, promise, fact, quest): it makes nothing, and answers what already stands near the name and kind given and what the lore and the story say that bears on it."
  trial: "Use true to see what the call would do without keeping it. Other operations can also take the name of a trial. Merge takes only true or no trial."
---
Applies operations to the world's recorded state in order, each on the state the ones before it left; a later one may name what an earlier one made. It answers with what each one wrote and under which ids, what changed, and what does not add up. A name that is not there, or a value that is none of the choices, answers the whole call with what would work and records nothing.

The operations, each named by op: move, place, give, wear, store, pay, pass_time, set, fact, quest, relate, spawn, horizon, act, stage, promise, deliver, merge.

The Author or Keeper can merge two records after checking that both name the same item. Read the merge entry in the guide first. With permission to merge only, send just the merge operation.

stage builds a moment's place whole in one operation: the place, its way, its grid with its ways in and its fixtures, and who and what is on it. promise marks something as owed to the world and not yet built, with what is settled of it. deliver builds what was promised, in full. An operation that makes something, asked with near, makes nothing and answers what stands near it; made without near, its answer carries the same list. With trial, the call is tried and nothing is kept, or it is made in a trial of yours.

Before an operation you have not made, read the guide (tool_search with guide "world_apply"): each operation, the arguments it takes and what they mean, and a worked call.
