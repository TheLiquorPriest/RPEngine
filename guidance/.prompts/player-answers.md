---
description: The sentences the Assistant's player tools answer with (play_state, play_chips, play_chip_answer, play_fix, play_action, play_timelapse, play_map_display, play_journal, play_due, play_org, play_thing_use, play_hold). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
state_read: The chat {{chat}}'s state at {{#at}}{{at}}{{/at}}{{^at}}the whole{{/at}} is in the data.
state_outline: The state at {{at}} is {{size}} characters, more than one answer holds: the data gives its outline; read further into it with a pointer, or in pieces with offset.
state_piece: Characters {{from}} to {{to}} of {{size}}; the data gives where to read on.
state_bad_pointer: The pointer {{at}} cannot be read: {{why}}
state_nothing_at: The state holds nothing at {{at}}.
chips_none: No chip is under the replies, and the Keep report has no line.
chips_listed: {{n}} {{#one}}chip{{/one}}{{^one}}chips{{/one}}{{#anyWaiting}}, {{waiting}} waiting for an answer{{/anyWaiting}}; the data gives each with its choices.
chip_choice_unknown: The chip {{chip}} has no choice {{choice}}: a question takes go or no, and an Undo takes undo. Nothing was changed.
chip_go: The user's go-ahead reaches the question {{chip}}; the write goes ahead.
chip_no: The user's no reaches the question {{chip}}; the agent is told it was refused.
chip_settled: The question {{chip}} was answered already, so nothing was done.
chip_unknown: No question {{chip}} waits, so nothing was done.
undone: The change {{chip}} is taken back.
undo_refused: The change {{chip}} was not taken back: {{words}}
fix_one_at_a_time: Nothing was changed: give one fix at a time: a fix name, or an entity and a field with a value, or the time, or the hint.
fix_name_or_field: Nothing was changed: give a fix name or an entity and a field, not both.
fix_unknown: There is no HUD fix {{fix}}: they are place, weather, cash and scene; for any other field give an entity and a field. Nothing was changed.
fix_none_now: The HUD has no {{fix}} fix now; /hud/fixes in play_state shows the ones it has. Nothing was changed.
fix_needs_target: Nothing was changed: give the entity and the field to fix.
fix_needs_value: Nothing was changed: give value, what the field should hold.
fix_made: The correction is made as the user's own edit{{#hasUndo}}; play_chip_answer takes it back with the id {{undo}}{{/hasUndo}}. No message was written and no reply started.
tap_refused: It was not applied: {{words}}
action_played: The action {{action}} is played as the next turn: its line is in the chat as the message {{message}}, and the Author's reply is started.
action_held: The action {{action}} is held for the user's next message; it plays a turn when that is sent.
action_recorded: The action {{action}} is done at once, off screen, as the user's own edit{{#hasUndo}}; play_chip_answer takes it back with the id {{undo}}{{/hasUndo}}. No message was written and no reply started.
timelapse_target_needed: Nothing was changed: give target, how far to skip, such as {"type": "duration", "minutes": 120}.
timelapse_none: The chat {{chat}} offers no timelapse now. Nothing was changed.
timelapse_blocked: The chat {{chat}} cannot timelapse now: {{why}} Nothing was changed.
timelapse_not_played: The timelapse was not played as a turn. Nothing was changed.
timelapse_played: The timelapse is played as the next turn: its line is in the chat as the message {{message}}, and the Author's reply is started.
map_display_unknown: The map shows as knowledge or fog, not {{display}}. Nothing was changed.
map_display_set: The chat {{chat}}'s map shows {{display}} from now on. Nothing of the story or the chat's state changed.
turn_joined: Turn {{turn}} was joined to turn {{joined}}: ask for turn {{joined}} instead.
journal_read: The Journal's notes of the chat {{chat}}{{#at}} (at {{at}}){{/at}} are in the data.
due_read: What the turn's time brought due in the chat {{chat}}{{#at}} (at {{at}}){{/at}} is in the data.
org_page: The page of {{org}} in the chat {{chat}}{{#at}} (at {{at}}){{/at}} is in the data.
org_needed: Nothing was read: give org, the organization's id.
org_none: The player's character knows of no organization {{org}} in the chat {{chat}}, or the chat plays no world.
thing_needed: Nothing was read: give thing, the thing's id.
thing_use_none: No one is given the use of {{thing}} beyond a grant, or it is not the player's character's.
thing_use_read: {{n}} {{#one}}ground{{/one}}{{^one}}grounds{{/one}} on which people may use {{thing}} beyond a grant {{#one}}is{{/one}}{{^one}}are{{/one}} in the data.
hold_needs_action: Nothing was held: give action, one of the world's actions by its id.
hold_held: The press {{action}} is held for the user's next message; nothing was played now.
hold_taken_back: The press {{action}} was held already, so it is taken back; nothing waits for it now.
read_outline: What is at {{#at}}{{at}}{{/at}}{{^at}}the top{{/at}} is {{size}} characters, more than one answer holds: the data gives its outline; read further into it with `at`, or in pieces with `offset`.
read_piece: Characters {{from}} to {{to}} of {{size}}; the data gives where to read on.
read_bad_pointer: The pointer {{at}} cannot be read: {{why}}
read_nothing_at: The answer holds nothing at {{at}}.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no way to reach the play pages here, so nothing was done.
