---
description: world_shipped_take as the model is told it - what the tool does, and what each of its arguments is.
doing: taking the shipped version of data tables into a draft
arguments:
  world: "The world's id, from worlds_list; left out, the world this thread's chat plays."
  tables: "The ids of the data tables to take, as world_updates lists them."
  version: "The draft version you last read, from world_draft_read: a write on any other version is not written."
  base: "The revision the draft began from, as you read it; left out, none."
---
Takes the version this build ships of each named data table into the world's draft, as Build's Data updates does, in place of the draft's own copy of it. The draft's own edits of such a table are replaced, so show the user which tables and ask first. A draft that has moved on since `version` is not written, and the answer says so.
