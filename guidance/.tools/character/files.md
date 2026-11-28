---
description: How a character keeps things in their own place, in their terms - file_find, file_read and file_write. It says how to call them, not when.
---
Your own place is a folder that is yours alone. `file_find` with `by` list and no `path` shows the way to it from the top; give the path it shows to read or write there. A name you choose there makes a thing of that name.

    file_find {"by": "list", "depth": 3}
    file_write {"path": "<the path file_find showed>/journal.md", "op": "append", "text": "The ferryman would not take my coin. Why?\n"}
    file_read {"path": "<the path file_find showed>/journal.md", "how": "part", "start": 1}

`file_write` takes `op`: write (the whole thing, new or again), append (add to its end), edit (`old`, the words exactly as they stand, and `new`, what replaces them) or delete. Its answer shows what the thing now says, so you need not read it again.
