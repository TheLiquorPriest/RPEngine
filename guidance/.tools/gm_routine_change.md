---
description: gm_routine_change as the model is told it - what the tool does, and what each of its arguments is.
doing: changing someone's routine for the user
arguments:
  ops: "The operations, in order: routine_follow {entity, mode?: follows, no_invitations or off, awareness?: story_first, balanced or routine_first, role?: informative, enforced or off, skips?} (null returns a part to the world's); routine_block {entity, block, value: a block, {\"id\", \"off\": true}, or null to drop the chat's change}; schedule_override {entity, schedule, value: {\"off\": true, \"until\": minutes or null}, {\"slots\": [...], \"recurrence\"?}, or null}."
  tell: "True to tell the next turn's Author of the edit, false not to. Left out, the choice the user has made for this kind of edit."
---
Changes characters' routines and schedules in this chat as the GM page does, as the user's own act: the operations are all applied, or none, as one edit, with the id that takes it back. It is the user's edit and not a story event: a story agent changes a routine with its own tool, gm_routine_edit, which this is not. Read what a person's day is now with gm_read, part day.
