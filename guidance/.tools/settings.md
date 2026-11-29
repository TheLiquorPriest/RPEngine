---
description: How the Assistant's settings tools are called - settings_read, settings_set and switches_read. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
The settings family is the Settings page: what RPE does for a chat or for every chat is a setting, kept in a config file at a level. settings_read finds and reads them. settings_set writes one, at the global level for every chat, at the character level for every chat of this chat's character, or at the chat level for this chat alone. Every limit and fixed value of RPE is a setting with a default, and the value is taken as set. Read a setting before you change it, say its old and its new value, and say where it is set. switches_read lists what runs a command or calls out and whether each waits, is on or is off; only the user turns one on, with `rpe allow` on the server.

    tool_use {"name": "settings_read", "args": {"find": "retry"}}
    tool_use {"name": "settings_set", "args": {"key": "docs.searchHits", "value": 12, "level": "global"}}
