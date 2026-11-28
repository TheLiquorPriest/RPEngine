---
description: How the Assistant's chats tool is called - chats_list. It says how to call it, not when. Delete this file and an agent that finds it by search is given no such guide.
---
chats_list takes nothing and changes nothing. It gives every chat RPE knows of: those it played, the most recently played first, then those it holds but never played, by name. Each comes with its id, its name in Lumiverse, when RPE last played it, whether a run of it goes on now, and whether it plays a world. A tool that works on a chat takes its id as `chat`.

    tool_use {"name": "chats_list", "args": {}}
