---
description: How the reads of a turn's work are called - turns_list, turn_read, turn_file_read, runs_list, sessions_list and session_read. They only read, and are within the reach of the Author, the heads and the Assistant. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
These six read any work of the chat's turns and change nothing. turns_list gives the chat's turns, newest first. turn_read gives an overview of one turn with its ledger (the message and how it came, its outline, each piece of work with whose it was and who woke it, the reply's parts, and what it owes, item by item), its runs, what it changed by lane, and its folder. Give `run` to read that run’s records, with `from` for the first record number. turn_file_read reads one file of a turn's folder. runs_list gives what is at work now. sessions_list gives the chat's sessions, and session_read one: what it is doing, what it holds with each thing's size, and each piece of its work. A turn is named by its id, and a session by its key (`@gm`, `@character:` and an id) or its id. What an agent of the company is answered is the work and its state: who did what, what was said, who waits on whom. The counts of calls, tokens and time are left out of it, unless the player's setting shows them to the agents (`turn.figuresToAgents`).

    tool_use {"name": "turns_list", "args": {"limit": 5}}
    tool_use {"name": "turn_read", "args": {"turn": "a-turn-id"}}
    tool_use {"name": "session_read", "args": {"session": "@keeper"}}
