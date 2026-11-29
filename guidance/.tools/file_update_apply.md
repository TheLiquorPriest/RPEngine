---
description: file_update_apply as the model is told it - what the tool does, and what each of its arguments is.
doing: applying an update to a file
arguments:
  path: "The user's file, by its path as file_updates_list gives it."
  how: "merge: write his file with the update's changes and his own. shipped: take his file away, so that the shipped file of its name is in force. keep: leave his file as it is and settle the update for it, so that it is not offered again. text: write the text given in `text`, where a merge left places to settle."
  hash: "The hash file_updates_list gave for the file. A file that has changed since is neither written nor taken away, and the answer gives its hash now."
  text: "With `how` text: the file's whole text as the user settled it, every place decided and no marker line left in it."
  level: "Not used: the path names the level."
---
Does for one of the user's own files what he chose about an update that waits for it. An update never changes a file of the user's by itself, and neither do you. This writes over his file or takes it away, so ask him before you call it, with what would change before him: file_updates_list names the files, and with `path` gives what the update changed in one and what a merge comes to. Call this only once he has said which he wants for that file. `merge` writes his file with the update's changes and his own. Where both changed the same lines it writes nothing, and answers the merged text with each such place between marker lines: show him each place with his lines and the update's, and write what he decides with `how` text. A copy he changed nothing in holds nothing of his, so `merge` takes it away and leaves the shipped file in force, as `shipped` does. `keep` changes no file. The text his file held is kept as an earlier version whenever it is written over or taken away, and the Files page's versions list brings it back.
