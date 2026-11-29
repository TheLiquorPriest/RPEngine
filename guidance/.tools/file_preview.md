---
description: file_preview as the model is told it - what the tool does, and what each of its arguments is.
doing: previewing a prompt part
arguments:
  path: "The part's file: a prompt part (`@shipped/.prompts/briefing.md`) or a tool's description (`@global/.tools/lore_read.md`), as files_list gives it."
  text: "The part as you or the user are drafting it, header and body. Left out, the part in force."
  level: "Not used: the path names the level."
---
Renders a prompt part or a tool's description as RPH renders it for the chat, as typed or as saved, and writes nothing. It gives every field the part names, the values of its last use in the chat (none before it was ever used there), its text with them filled in, the fields that had no value, and why it does not read or what of it is shown as written, each with its line.
