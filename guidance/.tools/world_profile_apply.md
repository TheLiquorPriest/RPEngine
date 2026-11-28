---
description: world_profile_apply as the model is told it - what the tool does, and what each of its arguments is.
doing: bringing a ruleset profile into a world's draft
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
  profile: "The profile's id."
  choices: "For each part both the draft and the profile have, whose to keep: `mine` or `profile`; a part left out keeps the draft's own."
  version: "The draft version you last read, from world_draft_read: a write on any other version is not written."
  base: "The revision the draft began from, as you read it; left out, none."
---
Brings a ruleset profile into the world's draft in one write, as Build's Start from a profile does: its fields on the people's kind, its checks, actions, data tables, progression, sheet and minimums, each part both the draft and the profile have going the way `choices` says. The answer gives where the draft stands after and its checks. A world is read by every turn of every chat that plays it, and a profile replaces whole parts of its rules: show the user which parts of theirs it would replace, take theirs where they did not agree to losing it, and call this once they have said yes. A draft that has moved on since `version` is not written, and the answer says so.
