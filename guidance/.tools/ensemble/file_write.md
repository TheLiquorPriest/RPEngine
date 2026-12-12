---
description: file_write as an ensemble's session is told it - keeping a thing in the group's own place, and what each of its arguments is.
doing: keeping something of the group's own
arguments:
  path: Where the thing goes, within your group's own place, written as file_find shows it; a new name makes a new thing there.
  op: What to do - write (make the thing, or write it again whole), append (add to its end, making it if needed), edit (change a piece of it), or delete (throw it away).
  text: For write and append, the words.
  old: For a single edit, the words to replace, exactly as they stand.
  new: For a single edit, the words to put in their place.
  all: For a single edit, replace the old words everywhere they stand, not only once. Not used with edits.
  edits: For edit, several changes in one call, each matched once against the thing before the call, with no overlap; all apply or none. Given alone, without old, new or all.
  edits.old: The words to replace, exactly as they stand.
  edits.new: The words to put in their place.
---
Keeps a thing in your group's own place, the one place your group can write in: a ledger, a roster, notes your members keep. It says what changed and how long the thing is now, and shows what it now says: all of it after a write or an append, the lines that changed, with their numbers, after an edit. It lasts until you change it.
