---
description: file_updates_apply_all as the model is told it - what the tool does, and what each of its arguments is.
doing: bringing the user's files up to date
arguments:
  preview: "true lists what it would apply and what it would leave, and does nothing."
---
Does the Files page's Bring all up to date: applies every update that waits for a file of the user's and goes into it cleanly, their own changes kept, and every split of a definition saved whole on an earlier build that is clean; and lists the rest, each with why it was left: both changed the same lines, or a line of a definition is overridden somewhere and needs the user's choice. Nothing of the user's is lost: each file's text before is kept as an earlier version. Show the user the preview first, and apply only on their word. What it leaves is settled a file at a time, with file_update_apply and definition_split.
