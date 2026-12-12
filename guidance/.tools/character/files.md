---
description: How a character keeps things in their own place, in their terms - file_find, file_read and file_write. It says how to call them, not when.
---
Your own place is a folder that is yours alone, and the start of what you are given names it. Write its path first, as it is named there; a name you choose inside it makes a thing of that name. `file_find` with `by` list and that path shows what you keep there.

    file_find {"by": "list", "path": "<your own place>"}
    file_write {"path": "<your own place>journal.md", "op": "append", "text": "The ferryman would not take my coin. Why?\n"}
    file_read {"path": "<your own place>journal.md", "how": "part", "start": 1}

`file_write` takes `op`: write (the whole thing, new or again), append (add to its end), edit (`old`, the words exactly as they stand, and `new`, what replaces them; or `edits`, several such pairs in one call with no overlap) or delete. Its answer shows what the thing now says, so you need not read it again.
