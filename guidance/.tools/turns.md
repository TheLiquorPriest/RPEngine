---
description: How the Assistant's turns tools are called - turns_list, turn_read, turn_usage, turn_change_undo and usage_read. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
The turns family is the Turns and Usage pages: a chat's turns, what each did and what it cost in tokens. turns_list gives a chat's turns newest first. turn_read gives one with its runs' records, its changes and its folder. turn_usage gives where its tokens went, agent by agent and call by call. turn_change_undo undoes one change of a turn as the user's own, on their word. usage_read gives what a span of the user's calls spent, by agent, purpose, part, chat and day. Every figure is tokens, never money. A turn is named by its id, in the chat the tool works on.

    tool_use {"name": "turns_list", "args": {"limit": 10}}
    tool_use {"name": "turn_usage", "args": {"turn": "a-turn-id"}}
