---
description: How the Assistant's tools over the user's files are called - files_list, file_open, file_save, file_new, file_move, file_copy, file_delete, file_compare. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
These tools do what the Files page lets the user do with his files, as his own act, at a level: the shipped level (read-only), the global level, a character's (every chat of that character) and a chat's. A path is a path of the Files page: `@shipped/...`, `@global/...`, `@character/...`, or a path of the chat's own level. A tool that makes or changes a file writes it as the user's own at `level`; a shipped file is never changed. A thread of no chat reaches the shipped and global levels; a tool names a chat in `chat` to reach that chat's levels.

files_list takes a folder and gives its entries a page at a time; with `search` it looks in the names and the text of the files instead. file_open reads a file in pieces and gives its hash. file_save writes the file's whole text, and sends the hash you read: where the file changed since, nothing is written and the answer gives its hash now. file_new makes a file or a folder, blank, from your text, or from the shipped file of its name. file_move and file_copy take `from` and `to`. file_delete destroys: ask the user first, with the file's text before him, and call it once he has said yes; it keeps the file's earlier versions unless you say to drop them. file_compare sets a file beside the shipped one, an update's change to it, or an earlier version.

    tool_use {"name": "files_list", "args": {"folder": "@global/.rules"}}
    tool_use {"name": "file_open", "args": {"path": "@global/.rules/kindness.md"}}
    tool_use {"name": "file_save", "args": {"path": "@global/.rules/kindness.md", "text": "Be kind.\n", "hash": "<the hash file_open gave>"}}
