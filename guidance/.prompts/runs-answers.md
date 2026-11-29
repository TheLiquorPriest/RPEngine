---
description: The sentences the Assistant's runs tools answer with (runs_list, run_stop, run_pause, run_say, approval_answer, chat_settle). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
runs_listed: {{n}} {{#one}}run{{/one}}{{^one}}runs{{/one}} at work{{#anyHeld}}, {{held}} held by the user's pause{{/anyHeld}}; {{waiting}} {{#oneQuestion}}question waits{{/oneQuestion}}{{^oneQuestion}}questions wait{{/oneQuestion}} for the user's word.
runs_none: Nothing is going on, and no question waits for the user's word.
run_stopped: Turn {{turn}}'s run is told to stop; it ends where it stands, and what it recorded stays.
run_paused: Turn {{turn}}'s run is held before its next model call; the call in flight finishes.
run_resumed: Turn {{turn}}'s run goes on.
run_said: What was said reaches the lead of turn {{turn}}'s run at its next model call.
run_not_going: Turn {{turn}} has no run going on now, so nothing was done.
run_not_held: The run of turn {{turn}} is not held by the user's pause, so nothing was done.
run_not_say: Nothing was said: turn {{turn}} has no run going on now, or the words were empty.
approval_yes: The user's yes reaches the question {{approval}}; the write goes ahead.
approval_no: The user's no reaches the question {{approval}}; the agent is told it was refused.
approval_settled: The question {{approval}} was answered already, so nothing was done.
approval_unknown: No question {{approval}} waits, so nothing was done.
settle_begun: Settle now is begun on the chat's newest turn {{turn}}: the run {{run}} writes nothing into the chat.
turn_joined: Turn {{turn}} was joined to turn {{joined}}: ask for turn {{joined}} instead.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no way to stop a turn here, so nothing was done.
