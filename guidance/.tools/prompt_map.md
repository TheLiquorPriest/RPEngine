---
description: How the Assistant's prompt map tools are called - prompt_map_edit and prompt_map_history. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
The prompt_map family is the Prompt page's doings: prompt_map_edit makes one of the user's five edits to the prompt map as found in a turn's prompt, kept as theirs for every chat on the preset, and prompt_map_history reads each turn's prompt notices and front, newest first. The map itself is read with the `prompt` tool. A turn is named by its id, in the chat the tool works on.

    tool_use {"name": "prompt_map_edit", "args": {"edit": "rename", "marker": "preset.main", "to": "preset.narration"}}
    tool_use {"name": "prompt_map_history", "args": {"limit": 10}}
