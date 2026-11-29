---
description: world_draft_edit as the model is told it - what the tool does, and what each of its arguments is.
doing: editing a world's draft
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
  ops: "The JSON Patch operations (RFC 6902), each an object with `op`, `path` and, where it takes one, `value`; applied all or none, at the draft's own limits (the settings `worlds.maxPatchOps` and `worlds.maxPatchChars`)."
  version: "The draft version you last read, from world_draft_read: a write on any other version is not written."
  base: "The revision the draft began from, as you read it; left out, none."
---
Applies a patch to the world's draft as Build's editor does, with the world's own checks: the answer gives where the draft stands after (its version, the revision it began from, whether it is stored) and its checks. Name the `version` you read: where the draft has moved on since (the user wrote in Build, or another agent), nothing is written and the answer says so, with the draft as it now stands, so that you can read it again. What the world's own rules refuse is told as the refusal, and the draft stands as it was. A world is read by every turn of every chat that plays it, and an invented price, distance or name becomes fact there: show the user what the patch adds or replaces before you make it, write only what they gave you or agreed to, and make it on their word. A draft changes nothing a chat plays until it is committed (world_draft_commit) and the chat is moved on (chat_upgrade).
