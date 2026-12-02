---
description: file_updates_list as the model is told it - what the tool does, and what each of its arguments is.
doing: reading what an update left waiting
arguments:
  chat: "The chat whose own level and whose character's are read beside the user's global level, by its id (chats_list gives them). Left out, this thread's chat, or every chat's in a thread of no chat."
  all: "True to read the levels of every chat, whatever chat this thread is of."
  path: "One file alone, by its path as the list gives it. The answer then holds what the update changed in the shipped file, line by line, and the text a merge would come to."
---
Lists the user's own files that stand behind the shipped file of their name. An update lays the shipped files again and never changes a file of the user's. So a copy the user made of a shipped file (a definition saved as his own, an instruction file, a rule) stands in its place as he left it: what later updates brought to the shipped file is not in it, and does not reach his agents. For each such file the answer's data says where it is, when the update came, how many lines it added to the shipped file and took out of it, whether his copy is the earlier shipped file with nothing of his own in it (`untouched`), whether the update's changes go into his file cleanly or leave places both he and the update changed (`merge`), whether RPE can tell which shipped text his copy was made from (`base`), whether it is a file he made before an update brought a shipped file under its name (`arrived`: nothing to merge; he can compare the two, take the shipped file in its place, or keep his), and when he settled it, where he has. With `path` it gives one file's changes line by line and the merged text, each place to settle between marker lines. Nothing is changed.
