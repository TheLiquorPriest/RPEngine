---
description: backup_make as the model is told it - what the tool does, and what each of its arguments is.
doing: making a backup
---
Makes a backup now, as "Make a backup now" does on the Storage page: the same archive `rpe backup` makes, of the database, every session's store and the file tree, in the backups folder, readable by the user alone and never written over another. It takes time, and as much room as the data takes. The user is asked first: say what backups_list says a backup would hold (its size, and what it leaves out), and call this only on their yes. It is refused, in RPE's words, where the database is not there yet or a backup of that second exists. The answer names the archive, its size, its hash and what it left out.
