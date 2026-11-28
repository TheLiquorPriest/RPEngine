---
description: journal_read as the model is told it - what the tool does, and what each of its arguments is.
doing: reading the player's journal
arguments:
  turn: "A turn's id: the journal as it stood at that turn; left out, at the chat's newest."
  at: "A JSON pointer into the answer, to read a part of it; left out, the whole."
  offset: "Where to begin reading the answer's text, a piece at a time, when it is longer than one answer holds."
---
Reads the Quests page's journal: each quest the player may see, with the stages the player may see, each with what the Author called on it and why. A quest the Author set to show the player nothing is absent, with no count. It is what the player's character knows of their quests, not the Author's whole record: quests_list and quest_read give that.
