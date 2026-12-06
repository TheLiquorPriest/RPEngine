---
description: The sentences a character's own tools answer it with (recall, remember, reflect, dream, mind_set, relate, self_read), in the character's terms. Only the lines that differ from the general file are here; every other line is the general one's. Every field the general line fills is kept.
format: lines
---
question_none: {{tool}} could not answer your question for you, since nobody reads for you here. Do it again without the question, and read it yourself.
store_unread: That could not be kept or read: {{why}}
engine_fault: {{tool}} failed, and not through anything you did. Nothing was kept.
receipt_kept: This is {{tool}}'s answer in short. The whole of it, {{chars}} characters, is kept with the story's record ({{path}}), not with you: what you kept is yours already.
receipt_left: {{left}} of the {{of}} ids {{tool}} kept things under are left out here, to keep this short; the whole lists them all.
unknown_id: Operation {{n}} ({{op}}): {{who}} has no {{part}} {{id}}.{{#near}} The nearest {{who}} has: {{near}}.{{/near}}
plays_none: {{tool}} is a person's own, and you are no one in the story here.
own_other: {{tool}} goes back over your own life and nobody else's: you are {{who}}, and you asked after {{asked}}. What you know of anyone else is what your own memories, feelings and knowledge hold of them.
own_parts: These are the parts of what you have lived, each with how many things it holds{{#sized}} and their size whole, in tokens{{/sized}}. {{tool}} with a part goes back over it: by id, day, scene, name, subject or tier as the part takes, and with how gist each thing by its gist.
own_not_by: {{part}} is not gone over by {{field}}.{{#takes}} It is gone over by {{takes}}.{{/takes}}{{^takes}} It is read whole, or with how gist.{{/takes}}
own_none: You hold nothing in {{part}}{{#narrowed}} that matches{{/narrowed}}.
own_unknown_id: You have no {{id}} in {{part}}.{{#near}} The nearest you have: {{near}}.{{/near}}
own_taken: You have taken in {{id}} already, so it does not come back here: whatever you kept of it is in your memories, and recall brings those back.
own_no_file: You carry no old mind file {{name}} that waits to be filed.{{#files}} Those that wait: {{files}}.{{/files}}
own_filed: Filed: {{files}}. {{#one}}It is{{/one}}{{^one}}They are{{/one}} not put before you again, and {{#one}}stays{{/one}}{{^one}}stay{{/one}} on your record as written.{{#left}} Still to file: {{left}}.{{/left}}{{^left}} Nothing you carried waits to be filed now.{{/left}}
own_when_unread: Memory {{n}}: {{when}} is not a time the story's calendar reads, so {{#stands}}it stays where it stood in your past{{/stands}}{{^stands}}you remember it as of now{{/stands}}. Send it again with its id and a when the calendar reads (a date, a day and an hour, or how long ago) to set it where it belongs in your past.
own_when_from: Memory {{n}} names what you perceived, so it is of that moment: its when ({{when}}) was not taken.
carried_knowledge: With the notes filed, {{count}} {{#one}}thing{{/one}}{{^one}}things{{/one}} that older record held that you know {{#one}}is{{/one}}{{^one}}are{{/one}} now part of what you know.
carried_plans: With the notes filed, {{count}} {{#one}}plan{{/one}}{{^one}}plans{{/one}} that older record still held open for you {{#one}}is{{/one}}{{^one}}are{{/one}} closed. What you mean to do now is on your mind.
own_no_days: Nothing in {{part}} has a day to it, so none of it is gone over by day. Ask by id{{#scenes}} or by scene{{/scenes}}.
own_unknown_day: Nothing in {{part}} is of {{day}}.{{#days}} The nearest days it holds: {{days}}.{{/days}}
own_no_scenes: Nothing in {{part}} is marked with a scene. Ask by id or by day.
own_unknown_scene: Nothing in {{part}} is of the scene {{scene}}: a scene is asked for by its id, as your outline names it.{{#scenes}} The latest scenes it holds: {{scenes}}.{{/scenes}}
own_no_side: The world holds no one who is you: no one is tied to you, and your name finds no one, or more than one.
own_side_names: This is what you have and own, by name and count{{#whole}}: {{shown}} tokens of {{whole}}{{/whole}}. {{tool}} with part game-side and no how gives all of it.
own_gists: {{#one}}This is its gist{{/one}}{{^one}}These are {{items}} gists{{/one}}: what stands for each thing you have lived{{#first}}; where one has none, first is the first line of it, which is no gist{{/first}}.{{#whole}} This shows {{shown}} tokens of {{whole}}; tokens is the size of each whole.{{/whole}} {{tool}} with the same part and an id brings one back whole.
own_faint: {{count}} of these {{#one}}has{{/one}}{{^one}}have{{/one}} faded and {{#one}}comes{{/one}}{{^one}}come{{/one}} by gist, marked faint. recall brings a memory back in full.
own_more: {{count}} more match{{#tokens}}, {{tokens}} tokens whole{{/tokens}}. Ask again with skip {{skip}} to read on, or narrow what you ask for.
no_memories_sent: Nothing was kept: send what you remember as a list of memories.
no_memories: Nothing comes back to you of {{cue}}.
more_memories: {{count}} more memories touch {{cue}}. Recall again with skip {{skip}} to bring them back.
top_left: The top of your mind holds {{limit}} at most, so {{count}} slipped down out of it to make room, the weakest first: {{ids}}. They are still memories; recall brings them back.
recall_not_kept: The story allows no change to the {{lane}} lane to be written, so remembering changed nothing: no memory was strengthened{{#top}} and none was kept at the top of your mind{{/top}}. What touches the cue is shown as it stands.
no_entries_sent: Nothing was set: send what is on your mind as a list of entries.
mind_holds: Your mind now holds {{count}} {{#one}}thing{{/one}}{{^one}}things{{/one}}, {{tokens}} tokens{{#added}}; this call added {{added}}{{/added}}{{#changed}}, changed {{changed}}{{/changed}}{{#dropped}}, took off {{dropped}}{{/dropped}}.
no_relationships_sent: Nothing was set: send the people you feel something about as a list.
