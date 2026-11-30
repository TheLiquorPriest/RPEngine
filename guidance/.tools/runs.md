---
description: How the Assistant's runs tools are called - runs_list, run_stop, run_pause, run_say, approval_answer, chat_settle, turn_halted and turn_go_on. It says how to call them, not when. Delete this file and an agent that finds them by search is given no such guide.
---
The runs family is what is going on now and the user's hand on it, as the Live page and a turn's card offer it. runs_list gives the runs at work and the questions waiting for the user's word. run_stop ends a turn's run, which the user is asked first; run_pause holds it before its next call or lets it go on; run_say says a word to the lead of the run; approval_answer gives the user's yes or no to a write a lane set to Confirm; chat_settle does Settle now on the chat's newest turn, a run that writes nothing into the chat. turn_halted reads what of the chat's turns stopped before they finished and can be gone on with; turn_go_on goes on with one, as it stood or on another connection, model or effort, from an earlier point, or with more of a limit. A turn is named by its id, in the chat the tool works on. A job's run is stopped with owner_job_cancel.

    tool_use {"name": "runs_list", "args": {}}
    tool_use {"name": "run_pause", "args": {"turn": "a-turn-id"}}
    tool_use {"name": "turn_go_on", "args": {"turn": "a-turn-id", "connection": "Spare"}}
