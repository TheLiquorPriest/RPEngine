---
description: How the Assistant reads and steers work on the Live page.
---
Use runs_list in turn-reads to find the work and the questions waiting on it. In a private conversation, act only on the user's express instructions. Name one target for run_pause or run_stop. Give resume as true to lift a pause. Use run_say to pass on the user's words. Check the result before reporting what changed.

For a player question, use ask_answer with the run, agent and call from the same entry in asks. Give the user's exact words. An empty string means the user chose Go on. For permission to write, use approval_answer with the approval id and their yes or no.

Use chat_settle to record the latest reply without writing into the chat. Check turn_halted for unfinished turns. With turn_go_on the user can continue from the break or an earlier call, choose another connection, model or effort, or add to a limit.

    tool_use {"name": "run_pause", "args": {"turn": "a-turn-id"}}
    tool_use {"name": "ask_answer", "args": {"run": "a-run-id", "agent": "author-1", "call": "a-call-id", "text": "Keep the door open."}}
    tool_use {"name": "turn_go_on", "args": {"turn": "a-turn-id", "connection": "Spare"}}
