---
description: How the Assistant's tools of the Quests page are called - journal_read, quests_list and quest_read. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
These tools do what the user reads on the Quests page. journal_read gives the player's journal, what the player's character may see of their quests; quests_list lists every quest of the chat in brief, a page at a time, with what the player may not know; quest_read gives one in full with every write made to it. They read only: a quest's stages are moved by the Author in the story, and the world's tracks and quests are changed in the world's draft with the worlds tools. They all work on a chat.

    tool_use {"name": "journal_read", "args": {}}
    tool_use {"name": "quests_list", "args": {"limit": 20}}
    tool_use {"name": "quest_read", "args": {"quest": "a-quest-name"}}
