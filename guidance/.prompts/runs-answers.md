---
description: The sentences the Assistant's runs tools answer with (runs_list, run_stop, run_pause, run_say, ask_answer, approval_answer, chat_settle, turn_halted, turn_go_on). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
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
run_private: Only the Assistant in a private thread can act on the user's instructions here.
run_target: Check the address in runs_list and give one target for this action.
run_missing: I could not apply that instruction to the selected work. Check what is running now.
run_control: {{#stop}}I asked {{id}} to stop.{{/stop}}{{#pause}}I asked to pause {{id}} before its next call.{{/pause}}{{#resume}}I asked to lift the pause on {{id}}.{{/resume}} Check the receipt for the work affected.
run_sent: I sent the user's words to {{to}}. Check the delivery record to see where they went.
ask_sent: I returned the user's answer to {{agent}}.
ask_missing: I could not match that answer to an open player question. Check the run, agent and call together.
approval_yes: The user's yes reaches the question {{approval}}; the write goes ahead.
approval_no: The user's no reaches the question {{approval}}; the agent is told it was refused.
approval_settled: The question {{approval}} was answered already, so nothing was done.
approval_unknown: No question {{approval}} waits, so nothing was done.
settle_begun: Settle now is begun on the chat's newest turn {{turn}}: the run {{run}} writes nothing into the chat.
turn_joined: Turn {{turn}} was joined to turn {{joined}}: ask for turn {{joined}} instead.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no way to stop a turn here, so nothing was done.
turn_halted_none: {{#turn}}Turn {{turn}} cannot be gone on with: it did not stop before it finished, or its work is no longer kept.{{/turn}}{{^turn}}No turn of this chat stopped before it finished with its work kept.{{/turn}}
turn_halted_listed: {{n}} {{#one}}turn of this chat stopped{{/one}}{{^one}}turns of this chat stopped{{/one}} before {{#one}}it{{/one}}{{^one}}they{{/one}} finished, with the work kept to go on with.
turn_go_on_started: Turn {{turn}} goes on{{#connection}} on {{connection}}{{/connection}}{{#from}} from call {{from}}{{/from}}; {{#keep}}the rest of the chat's reply is being written after what went out.{{/keep}}{{^keep}}the chat's reply is being written again.{{/keep}}
turn_go_on_refused: Turn {{turn}} did not go on: {{#is.none}}nothing of it can be gone on with any more{{/is.none}}{{#is.left}}it left the chat's path, or a later run took its place{{/is.left}}{{#is.running}}a run of the chat is under way{{/is.running}}{{#is.asked}}going on with a turn of the chat was asked already, and its reply is on its way{{/is.asked}}{{#is.point}}it has no call {{call}} to go back to{{/is.point}}{{#is.not_started}}the chat application would not start the reply: {{words}}{{/is.not_started}}.
