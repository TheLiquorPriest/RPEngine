---
description: How the Assistant's turns tools are called - turn_usage, turn_change_undo, usage_read, turn_request_read and usage_read_in. The reads of a turn's work (turns_list, turn_read, turn_file_read) have a guide of their own, turn-reads. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
The turns family is the Turns and Usage pages: a chat's turns, what each did and what it cost in tokens. turns_list and turn_read, which give a chat's turns, a turn overview and one run at a time, are in the family turn-reads, with turn_file_read. turn_usage gives where a turn's tokens went, agent by agent and call by call. turn_change_undo undoes one change of a turn as the user's own, on their word. usage_read gives what a span of the user's calls spent, by agent, purpose, part, chat and day; usage_read_in reads in the rows of calls played before they were kept. turn_request_read reads one model call's request as it was sent. Every figure is tokens, never money. A turn is named by its id, in the chat the tool works on.

    tool_use {"name": "turns_list", "args": {"limit": 10}}
    tool_use {"name": "turn_usage", "args": {"turn": "a-turn-id"}}
