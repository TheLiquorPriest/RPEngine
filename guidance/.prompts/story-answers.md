---
description: The sentences the story tools answer with (story_query, story_record). A tool's answer is data from the story record and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words. The lines named wants_ (what an argument takes) are words put inside the other lines. The Story page is told in these words too when it is refused (no_chat, no_turn, unknown_id, unreadable, and the lines named page_, which only the page uses). A tool that writes answers with a receipt, which ends with receipt_kept, the line that names the file its whole answer is in; delete that line and those tools answer whole, and delete receipt_left and a long receipt is not cut.
format: lines
---
no_chat: There is no chat {{id}} in the engine's records.
no_chat_run: {{tool}} works on a chat's story, and this run belongs to no chat: nothing was done.
question_none: {{tool}} handed your question to nobody: a question is answered by a reader, and you are given none (a reader has none of its own). Call it again without the question and read the answer yourself.
no_turn: There is no turn {{id}} in this chat.
turn_needed: Operation {{n}} ({{op}}): a record of a turn needs a turn, and this chat has none yet, so nothing was written.
no_operations: operations cannot be read: send a list of operations.
unknown_op: Operation {{n}}: op cannot be read, you sent {{value}}. It is one of: {{choices}}.
unreadable: {{field}} cannot be read{{#value}}: you sent {{value}}{{/value}}.{{#choices}} It is one of: {{choices}}.{{/choices}}
unreadable_op: Operation {{n}} ({{op}}): {{field}} cannot be read, you sent {{value}}.{{#choices}} It is one of: {{choices}}.{{/choices}}{{#wants}} It takes {{wants}}.{{/wants}}{{#says}} What you meant can go in {{says}}, which takes any words.{{/says}}
wants_names: a name, or a list of names
op_takes: {{op}} reads {{reads}}{{#needs}}, and needs {{needs}}{{/needs}}{{#new_needs}}, and a new one needs {{new_needs}}{{/new_needs}}.{{#ignored}} It does not read {{ignored}}.{{/ignored}}
not_read: Operation {{n}} ({{op}}) was recorded without {{left}}. It reads {{reads}}.
needs: Operation {{n}} ({{op}}) needs {{fields}}.
needs_one: Operation {{n}} ({{op}}) needs at least one of {{fields}}.
one_name: Operation {{n}} ({{op}}): who names one person, or plot.
no_message: Operation {{n}} ({{op}}): {{field}} names no message: you sent {{value}}, and the chat's messages are numbered 0 to {{last}}.
no_clock: Operation {{n}} ({{op}}): {{field}} is kept as you wrote it, {{value}}, but this chat keeps no story time, so it will not come up as due.
unreadable_time: Operation {{n}} ({{op}}): {{field}} is kept as you wrote it, {{value}}, but holds no date that can be counted from, so it will not come up as due. A date and time (YYYY-MM-DD HH:MM), a clock time (18:30) or a span from now (two days) can be counted.
unknown_id: {{#n}}Operation {{n}} ({{op}}): {{/n}}the story record on this path holds no {{#part}}{{part}} {{/part}}{{id}}.{{#near}} The nearest {{#part}}{{part}} {{/part}}ids it holds: {{near}}.{{/near}}{{#nothing}} {{nothing}}{{/nothing}}
nothing_stored: The story record holds no {{#part}}{{part}}{{/part}}{{^part}}item{{/part}} yet; story_query lists what it holds.
no_current: Operation {{n}} ({{op}}): there is no {{part}} yet. Open one with new.
current_closed: Operation {{n}} ({{op}}): the current {{part}}, {{id}}, is closed. Open a new one with new, or name {{id}} to write to it.
nothing_recorded: Nothing was recorded. Send the call again with that put right.
improvised: Operation {{n}} ({{op}}) is recorded as improvised{{#by}}, by {{by}}{{/by}}.{{#raised}} The player has what is improvised of this kind raised: say it to the Co-writer in a line.{{/raised}}{{#asked}} The player is asked whether it stands; it stands meanwhile.{{/asked}}
near_only: {{#n}}Operation {{n}} ({{op}}) {{/n}}{{^n}}{{op}} {{/n}}made nothing: it was asked what stands near {{name}}.
near_stands: Near {{name}} there already {{#one}}stands{{/one}}{{^one}}stand{{/one}}: {{found}}.{{#same}} If one of these is what you mean, use it; do not make a second.{{/same}}
near_found: {{name}} [{{id}}] ({{what}}{{#where}}, {{where}}{{/where}})
near_bears: What bears on {{name}} without naming it:
near_lore: - The lore, [{{id}}] {{title}}{{#why}} ({{why}}){{/why}}: {{line}}
near_story: - The story's record, {{part}}{{#id}} [{{id}}]{{/id}}: {{line}}
near_chat: - Message {{message}}: "{{words}}"
near_world: - The world, {{name}} [{{id}}]{{#where}} ({{where}}){{/where}}: {{line}}
near_none: Nothing stands near {{name}}, and nothing in the lore, the story's record, the chat or the world bears on it.
near_more: {{more}} more bear on it and are not listed; {{read}} reads them.
already_closed: Operation {{n}} ({{op}}): {{id}} was already closed.
stands_already: Operation {{n}} ({{op}}): this turn already holds this item, word for word, as {{id}}. Nothing was written a second time, and {{id}} stands as it is.
due_now: Operation {{n}} ({{op}}): it falls due at {{due}}, which is not after now ({{now}}), so it is due at once.
due_now_undated: Operation {{n}} ({{op}}): it falls due no later than now, so it is due at once.
overlay_unknown: Operation {{n}} (overlay): there is no lore entry {{entry}}.{{#near}} Near: {{near}}.{{/near}}
store_unread: The story record could not read that call: {{why}}
turn_joined: This turn, {{turn}}, was joined to turn {{joined}}, the turn the continue extended, so nothing was read or recorded here. Address turn {{joined}} instead.
engine_fault: {{tool}} failed in the engine, not in your call: the fault is in RPE's log. Nothing was recorded.
receipt_kept: This is {{tool}}'s receipt. Its whole answer, {{chars}} characters, is in {{path}}.
receipt_left: {{left}} of the {{of}} ids {{tool}} wrote under are left out of this receipt, to hold it to its size; the file lists them all.
quest_unresolved: Operation {{n}} ({{op}}): the quest {{quest}} names no quest of this world, so it is kept as the words you wrote and tied to none.
place_unresolved: Operation {{n}} ({{op}}): the place {{place}} names no place of this world, so it is kept as the words you wrote and tied to none.
none: Nothing in the story record matches.
no_clock_due: This chat keeps no story time, so nothing falls due.
more: {{count}} more match{{#tokens}}, {{tokens}} tokens whole{{/tokens}}. Ask again with a part, a range or a name to see them, or with how gist for each by its title and summary; the next is {{next}}.
gists: {{#one}}This is its gist{{/one}}{{^one}}These are {{items}} gists{{/one}}: what the record holds that stands for each, its title and its summary{{#first}}; where an item has neither, first is the first line of its text, which is no summary{{/first}}.{{#whole}} This shows {{shown}} tokens of {{whole}}; tokens is the size of each whole.{{/whole}} story_query with an id reads one whole.
correction_empty: Nothing of that could be corrected: {{id}} takes {{fields}}.
correction_ignored: {{id}} does not take {{fields}}, so {{fields}} was left out.
timeline_gone: The timeline has no {{id}} any more, so the page after it cannot be told. Read the timeline again from its start.
so_far_unavailable: The story so far is not worked out here.
quest_gone: The quests have no {{id}} any more, so the page after it cannot be told. Read the quests again from their start.
no_quest: The chat has no quest {{id}}.
no_place: The chat has no place {{id}}.
place_gone: The places have no {{id}} any more, so the page after it cannot be told. Read the places again from their start.
page_not_taken: The request has {{field}}, which it does not take.{{#choices}} It takes {{choices}}.{{/choices}}
page_size: This list gives at most {{most}} a page, and this asks for {{value}}.
page_cursor: This cursor is not one this list gave: read the list again from its start, with no cursor.
replaced_later: {{#n}}Operation {{n}} ({{op}}): {{/n}}this wrote over what turn {{turn}} had set ({{what}}: {{was}}). If the later turn should stand, put it back.
