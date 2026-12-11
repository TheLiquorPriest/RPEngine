---
description: definition_split as the model is told it - what the tool does, and what each of its arguments is.
doing: splitting a definition saved whole on an earlier build
arguments:
  path: "The user's file, by its path as file_updates_list gives it."
  preview: "true shows what the split would carry and what it would leave, and does nothing."
  carry: "Lines that a setting, a profile or a connection overrides in some chat, by name, which the user chose to carry all the same: as keys they will stand over those."
  hash: "The hash file_updates_list gave for the file. A file that has changed since is not split, and the answer gives its hash now."
---
Splits a definition the user saved whole on an earlier build into the agent's own folder, at the level the file stands at. Each line of its header that differs from the shipped text it was made from becomes a key there; a list that differs is carried entry by entry. Where its text is the shipped text, nothing of it is kept and the shipped words are read. Where its text differs, it is kept as the user's own part in place of the shipped one, with the shipped parts shown beside it to bring across by hand; until they do, this build's words are not in force for that agent, and the answer says so. The file itself is then taken away and kept as an earlier version. Until a definition is split, its agent runs as it did on that build. Show the user the preview first, and split only on their word.
