---
description: file_compare as the model is told it - what the tool does, and what each of its arguments is.
doing: comparing a file
arguments:
  path: "The path of the user's file, as files_list gives it."
  with: "What to compare it with: shipped (the shipped file of its name), update (what updates changed in the shipped file since the user wrote theirs) or version (an earlier version of it kept). Left out, shipped."
  at: "With `version`: the time of the version, as the list gives it. Left out, the versions kept are listed."
  level: "Not used: the path names the level."
---
Compares one of the user's files with the shipped file of its name, with what an update changed in that shipped file since the user wrote their own, or with an earlier version of it. It gives every line that differs, as added or removed, with the line it stands at in the text that comes after. Nothing is changed.
