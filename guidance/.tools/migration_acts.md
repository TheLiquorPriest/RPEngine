---
description: How the Assistant's migration acts tools are called - migration_read, migration_switch_on, migration_connection_pick, migration_answer, migration_rehearse and engine_book_remove. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
These tools are the Migration page. migration_read reads it. The others do what the user presses on it: migration_switch_on switches an attached file on, migration_connection_pick picks a connection for an attached agent's work, migration_answer answers a chat the previous build left paused with keep or discard, migration_rehearse starts a read-only rehearsal, and engine_book_remove removes one of the previous build's books from Lumiverse. Except the rehearsal and the read, each is the user's own act: ask first, and say what will be written. That the user will not go back is their word, given on the Migration page; you never give it.

    tool_use {"name": "migration_read", "args": {"what": "summary"}}
    tool_use {"name": "migration_rehearse", "args": {}}
    tool_use {"name": "migration_answer", "args": {"chat": "a-chat-id", "choice": "keep"}}
