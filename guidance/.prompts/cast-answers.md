---
description: The sentences the cast tools answer with (cast_query, cast_update, perceive, recall, remember, reflect, dream, mind_set, relate, self_read). A tool's answer is data from the cast and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words. The lines named wants_ (what an argument takes) are words put inside the other lines, and the lines named own_ are those of self_read, a character's reading of its own record. The Cast page is told in these words too when it is refused (no_chat, no_turn, no_character, unreadable, and the lines named page_, which only the page uses). A tool that writes answers with a receipt, which ends with receipt_kept, the line that names the file its whole answer is in; delete that line and those tools answer whole, and delete receipt_left and a long receipt is not cut.
format: lines
---
no_chat: There is no chat {{id}} in the engine's records.
no_chat_run: {{tool}} works on a chat's cast, and this run belongs to no chat: nothing was done.
question_none: {{tool}} handed your question to nobody: a question is answered by a reader, and you are given none (a reader has none of its own). Call it again without the question and read the answer yourself.
no_turn: There is no turn {{id}} in this chat.
no_reply: There is no reply {{message}} on this path, so no turn is read by that number.
no_turn_here: turn this reads the turn at hand, and {{tool}} was called outside any turn. Give the number of a reply instead.
turn_joined: Turn {{turn}} was joined to turn {{joined}}, the turn the continue extended, so nothing was read or written here. Address turn {{joined}} instead.
store_unread: The cast could not read that call: {{why}}
engine_fault: {{tool}} failed in the engine, not in your call: the fault is in RPE's log. Nothing was recorded.
receipt_kept: This is {{tool}}'s receipt. Its whole answer, {{chars}} characters, is in {{path}}.
receipt_left: {{left}} of the {{of}} ids {{tool}} wrote under are left out of this receipt, to hold it to its size; the file lists them all.
no_operations: operations cannot be read: send a list of operations.
unknown_op: Operation {{n}}: op cannot be read, you sent {{value}}. It is one of: {{choices}}.
unreadable: {{field}} cannot be read{{#value}}: you sent {{value}}{{/value}}.{{#choices}} It is one of: {{choices}}.{{/choices}}
unreadable_op: Operation {{n}} ({{op}}): {{field}} cannot be read, you sent {{value}}.{{#choices}} It is one of: {{choices}}.{{/choices}}{{#wants}} It takes {{wants}}.{{/wants}}
outside_list: Operation {{n}} ({{op}}): {{field}} {{value}} is not one of what a {{field}} can hold: {{choices}}.{{#records}} Whatever you meant by it, write it in {{records}}, which keeps your words as given.{{/records}}
wants_name: a name or an id
wants_texts: a text, or a list of texts
wants_whole: a whole number from 0
op_takes: {{op}} reads {{reads}}{{#needs}}, and needs {{needs}}{{/needs}}{{#new_needs}}, and a new one needs {{new_needs}}{{/new_needs}}.{{#ignored}} It does not read {{ignored}}.{{/ignored}}
not_read: Operation {{n}} ({{op}}) was written without {{left}}. It reads {{reads}}.
top_not_read: {{left}} at the top of the call was not read: there {{tool}} reads {{reads}}. What belongs to one item of a list goes inside that item.
filed_inside: filed inside a memory is not read, so the files named there were not marked filed: name them in filed at the top of the call, beside memories.{{#files}} Still to file: {{files}}.{{/files}}
out_of_range: Operation {{n}} ({{op}}): {{field}} runs from {{min}} to {{max}}, and you sent {{value}}.
past_scale: Operation {{n}} ({{op}}): {{field}} runs from {{min}} to {{max}}, and you sent {{value}}. It was kept as sent.
no_ref: Operation {{n}} ({{op}}): {{said}} names nothing in the world{{#near}}; the nearest are {{near}}{{/near}}. It was kept as you wrote it, without a reference.
no_person: Operation {{n}} ({{op}}): no one in the world is named {{said}}{{#near}}; the nearest are {{near}}{{/near}}. The character was not tied to anyone.
needs: Operation {{n}} ({{op}}) needs {{fields}}.
cast_needs_as: Operation {{n}} ({{op}}): {{who}} is not cast on this path, so a group or a parked mark alone has no casting to go with. Send as too.
needs_one: Operation {{n}} ({{op}}) needs at least one of {{fields}}.
added: {{who}} was not in the cast, so they were added to it, not yet cast.
one_source: Operation {{n}} ({{op}}) binds one source: one of {{choices}}.
no_source: Operation {{n}} ({{op}}): Lumiverse holds no {{kind}} {{id}}.{{#near}} The nearest {{kind}} ids bound in this chat: {{near}}.{{/near}}
already_so: Operation {{n}} ({{op}}): {{who}} has no {{kind}} {{id}} bound, which was already so; nothing changed.
unknown_beat: Operation {{n}} ({{op}}): the story holds no beat {{id}}, so it is not linked{{#near}}; the nearest beats are {{near}}{{/near}}.
unknown_id: Operation {{n}} ({{op}}): {{who}} has no {{part}} {{id}} on this path.{{#near}} The nearest {{who}} has: {{near}}.{{/near}}
no_file: Operation {{n}} ({{op}}): {{who}} has no old mind file {{file}} on this path.{{#files}} Theirs are: {{files}}.{{/files}}
nothing_recorded: Nothing was written. Send the call again with that put right.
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
pinned: Operation {{n}} (cast): the player pinned {{who}} as {{as}}, and that stands. Your casting is kept for when the pin is taken away.
no_cast: No one is cast on this path yet.
no_character: There is no {{who}} in the cast{{#near}}; the nearest names are {{near}}{{/near}}.
ambiguous_character: {{who}} does not single out one character. Give the id of the person you mean.
no_knowers: No one the cast holds knows that.
notes_kept: The notes kept on a character are for those who run the story, and {{tool}} gives none to an agent that plays a character.
not_cast: {{who}} has no casting on this path.
more: {{count}} more in {{part}}{{#who}} for {{who}}{{/who}}{{#tokens}}, {{tokens}} tokens whole{{/tokens}}. Ask again with {{#who}}who {{who}} and {{/who}}skip {{skip}} to see them.
gists: {{#one}}This is its gist{{/one}}{{^one}}These are {{items}} gists{{/one}}: what the record holds that stands for each entry{{#first}}; where one has none, first is the first line of its text, which is no gist{{/first}}.{{#whole}} This shows {{shown}} tokens of {{whole}}; tokens is the size of each whole.{{/whole}} cast_query with the same who and part and no how reads them whole, and words narrows it.
no_perceptions: perceptions cannot be read: send a list of perceptions.
no_message: Operation {{n}} ({{op}}): there is no reply {{message}} on this path.
not_secret: Operation {{n}} ({{op}}): {{value}} is not a secret's id. A secret is named by the id the lore map shows it with.
no_world_secret: Operation {{n}} ({{op}}): this chat plays no world the engine can read, so it holds no secrets.
no_holder: Operation {{n}} ({{op}}): no one in the world is named {{who}}, so a secret cannot be held by them.
no_teller: Operation {{n}} ({{op}}): a secret someone was told is held with its teller, and no one in the world is named {{who}}.
many_named: Operation {{n}} ({{op}}): {{count}} people in the world are named {{who}}: {{ids}}.
unknown_secret: Operation {{n}} ({{op}}): this chat holds no secret {{secret}}{{#near}}; the nearest it holds are {{near}}{{/near}}.
secret_refused: Operation {{n}} ({{op}}): the secret {{secret}} cannot be held by {{who}} ({{code}}).
self_teller: Operation {{n}} ({{op}}): {{who}} was named as the one who told {{who}}; it is kept as first hand.
plays_none: {{tool}} is a character's own, and this agent plays no one.
own_other: {{tool}} reads your own record and nobody else's: you are {{who}}, and you asked for {{asked}}. What you know of anyone else is what your own memories, relationships and knowledge hold of them.
who_member: {{tool}} acts for one member of the group at a time, named in who, so nothing was done.{{#asked}} {{asked}} is not one of them.{{/asked}}{{#members}} The members: {{members}}.{{/members}}{{^members}} No one is cast in the group now.{{/members}}
own_parts: These are the parts of your record, each with how many entries it holds{{#sized}} and their size whole, in tokens{{/sized}}. {{tool}} with a part reads it: by id, day, scene, name, subject or tier as the part takes, and with how gist each entry by its gist.
own_not_by: {{part}} is not read by {{field}}.{{#takes}} It is read by {{takes}}.{{/takes}}{{^takes}} It is read whole, or with how gist.{{/takes}}
own_none: You hold nothing in {{part}}{{#narrowed}} that matches{{/narrowed}}.
own_unknown_id: You have no {{id}} in {{part}}.{{#near}} The nearest you have: {{near}}.{{/near}}
own_taken: {{id}} is taken in already and is not read again here: whatever you kept of it is in your memories, and recall brings those back.
own_no_file: You carry no old mind file {{name}} that waits to be filed.{{#files}} Those that wait: {{files}}.{{/files}}
own_filed: Filed: {{files}}. {{#one}}It is{{/one}}{{^one}}They are{{/one}} not given again, and {{#one}}stays{{/one}}{{^one}}stay{{/one}} on the record as written.{{#left}} Still to file: {{left}}.{{/left}}{{^left}} Nothing carried waits to be filed now.{{/left}}
own_when_unread: Memory {{n}}: {{when}} is not a time the story's calendar reads, so the memory {{#stands}}stays where it stood{{/stands}}{{^stands}}is kept as of now{{/stands}}. Write it again with its id and a when the calendar reads (a date, a day and an hour, or how long ago) to set it where it belongs.
own_when_from: Memory {{n}} names what was perceived, so it is of that moment: its when ({{when}}) was not taken.
carried_knowledge: With the notes filed, {{count}} {{#one}}statement{{/one}}{{^one}}statements{{/one}} the older record held of what {{who}} knows {{#one}}is{{/one}}{{^one}}are{{/one}} now {{#one}}a row{{/one}}{{^one}}rows{{/one}} of their knowledge.
carried_plans: With the notes filed, {{count}} {{#one}}plan{{/one}}{{^one}}plans{{/one}} the older record still held open for {{who}} {{#one}}is{{/one}}{{^one}}are{{/one}} closed there.
own_no_days: Nothing in {{part}} has a date, so none of it is read by day. Ask by id{{#scenes}} or by scene{{/scenes}}.
own_unknown_day: Nothing in {{part}} is of {{day}}.{{#days}} The nearest days it holds: {{days}}.{{/days}}
own_no_scenes: No scene is recorded for anything in {{part}}. Ask by id or by day.
own_unknown_scene: Nothing in {{part}} is of the scene {{scene}}: a scene is asked for by its id, as your outline names it.{{#scenes}} The latest scenes it holds: {{scenes}}.{{/scenes}}
own_no_side: The world holds no person you are: none is tied to you, and your name finds no one, or more than one.
own_side_names: This is your game side by name and count{{#whole}}: {{shown}} tokens of {{whole}}{{/whole}}. {{tool}} with part game-side and no how reads all of it.
own_gists: {{#one}}This is its gist{{/one}}{{^one}}These are {{items}} gists{{/one}}: what your record holds that stands for each entry{{#first}}; where one has none, first is the first line of its text, which is no gist{{/first}}.{{#whole}} This shows {{shown}} tokens of {{whole}}; tokens is the size of each whole.{{/whole}} {{tool}} with the same part and an id reads one whole.
own_faint: {{count}} of these {{#one}}has{{/one}}{{^one}}have{{/one}} faded and {{#one}}is{{/one}}{{^one}}are{{/one}} given by gist, marked faint. recall brings a memory back in full.
own_more: {{count}} more match{{#tokens}}, {{tokens}} tokens whole{{/tokens}}. Ask again with skip {{skip}} to read on, or narrow what you ask for.
no_memories_sent: memories cannot be read: send a list of memories.
no_memories: Nothing comes back for {{cue}}.
more_memories: {{count}} more memories touch {{cue}}. Recall again with skip {{skip}} to bring them back.
top_left: Top of mind holds {{limit}} at most, so {{count}} left it to make room, the weakest first: {{ids}}. They stay memories; recall brings them back.
recall_not_kept: The player allows no writes to the {{lane}} lane, so recalling changed nothing: no memory was strengthened{{#top}} and none was put at top of mind{{/top}}. What touches the cue is shown as it stands.
no_entries_sent: entries cannot be read: send what is on your mind as a list of entries.
mind_holds: {{who}}'s mind now holds {{count}} {{#one}}thing{{/one}}{{^one}}things{{/one}}, {{tokens}} tokens{{#added}}; this call added {{added}}{{/added}}{{#changed}}, changed {{changed}}{{/changed}}{{#dropped}}, took off {{dropped}}{{/dropped}}.
no_relationships_sent: relationships cannot be read: send a list of the people you feel something about.
page_no_entry: {{who}} has no entry {{id}} on this chat's record.
page_reword_invalid: Give the revision of entry {{id}} on {{who}}'s record and the full words to put there. Neither can be blank.
page_stale_entry: Entry {{id}} on {{who}}'s record has changed since you read it. Read the current entry and compare the two versions before editing it.
page_cannot_park: {{who}} needs a session of their own to park. Clear the parked mark when moving them into a group or taking away their individual part.
page_pin_needs_casting: A pin holds a casting: say how large a part {{who}} plays to pin it.
page_nothing_to_edit: Nothing was sent to change in {{who}}'s record.
page_note_needs_text: A new note on {{who}} needs its words: send text.
page_not_taken: The request has {{field}}, which it does not take.{{#choices}} It takes {{choices}}.{{/choices}}
page_take_in_going: What {{who}} has perceived is being taken in already in job {{job}}, which has what waits in hand, so no second job was started.
page_in_order_going: {{who}}'s record is being put in order already in job {{job}}, so no second job was started.
page_in_order_nothing: Nothing waits for {{who}}: every perception is taken in, no carried file is unfiled, and its mind is shown to it whole. No job was started.
page_in_order_not_played: No session plays {{who}} on this path ({{#as}}cast as {{as}}{{/as}}{{^as}}not cast{{/as}}), and a record is put in order by the agent that plays the character. Cast {{who}} as a principal or as a supporting character first. No job was started.
page_take_in_not_played: No session plays {{who}} on this path ({{#as}}cast as {{as}}{{/as}}{{^as}}not cast{{/as}}). Cast {{who}} as a principal or supporting character before asking them to take in what they perceived. No job was started.
still_struck: {{id}}{{#text}} ({{text}}){{/text}} stays struck: it was struck apart from {{from}}, so taking that strike back leaves it as it is.{{#secret}} The secret it gave, {{secret}}, is not held again.{{/secret}}
replaced_later: {{#n}}Operation {{n}} ({{op}}): {{/n}}this wrote over what turn {{turn}} had set ({{what}}: {{was}}). If the later turn should stand, put it back.
table_recorded: What reached each person at {{table}} is recorded{{#beats}}, for {{beats}}{{/beats}}, and is staged with the turn:
table_recorded_item: - {{who}}: {{count}} {{#one}}perception{{/one}}{{^one}}perceptions{{/one}}{{#asides}}, with what was theirs alone in {{asides}}{{/asides}}
table_since: Only what was said at {{table}} since it was last recorded was added.
table_retaken: {{beat}} was played again at {{table}}: what was recorded of its earlier take is replaced.
table_played_to: The time of those at {{table}} is marked as played to {{played_to}}: {{who}}.
table_none: There is no table named {{table}} in this turn's play{{#near}}; the nearest are {{near}}{{/near}}. Nothing was recorded.
table_no_person: Nobody at {{table}} plays a person, so there was nothing to record.
landed_told: Operation {{n}} (landed): told to {{who}}{{#line}}, in place of the line as played{{/line}}{{^line}}, as something of {{window}}{{/line}}. Nobody else receives it.
landed_no_reply: I could not open the play that led to this turn's reply. Nothing was told.
landed_no_line: Operation {{n}} (landed): no line said in this turn's play reads so{{#near}}; the nearest are {{near}}{{/near}}. Name the line as it was said, or the window the thing belongs to.
landed_ambiguous_line: Operation {{n}} (landed): more than one line fits: {{matches}}. Nothing was told for this line. Where the line has an id, give its window and id together. Otherwise leave it open for the keeper.
landed_no_window: Operation {{n}} (landed): there is no window {{window}} in this turn's play{{#near}}; the nearest are {{near}}{{/near}}. Nothing was told.
landed_nobody: Operation {{n}} (landed): nobody who plays a person was in {{window}}, so nobody was told.
known_about_head: What those named have said and learned of {{matter}}:
known_about_item: - {{who}}: {{line}} ({{from}})
known_about_none: - {{who}}: nothing they have said, learned or been reached by touches it.
known_about_person: What those present know of a matter is for whoever leads a table or weighs what a person takes on, and {{tool}} gives none of it to an agent that plays a person: what you know of it is in your own memory.
look_where: You are {{#place}}in {{place}}{{/place}}{{#within}}, in {{within}}{{/within}}.{{#hour}} It is {{hour}}{{#light}}, {{light}}{{/light}}{{#weather}}; {{weather}}{{/weather}}.{{/hour}}
look_people: Here with you: {{people}}.
look_person: {{name}}{{#where}}, {{where}}{{/where}}{{#doing}}, {{doing}}{{/doing}}
look_stranger: someone you do not know{{#seen}} ({{seen}}){{/seen}}{{#where}}, {{where}}{{/where}}
look_alone: Nobody else is here.
look_things: At hand: {{things}}.
look_thing: {{name}}{{#where}}, {{where}}{{/where}}
look_ways: Ways out: {{ways}}.
look_closer: To look closer at someone or something here, name them in at.
look_at_person: {{name}}: {{seen}}{{#wearing}} Wearing {{wearing}}.{{/wearing}}{{#holding}} Holding {{holding}}.{{/holding}}{{#doing}} {{doing}}.{{/doing}}{{#where}} {{where}}.{{/where}}
look_at_thing: {{name}}: {{seen}}{{#where}} {{where}}.{{/where}}{{#holds}} In it, as far as you can see: {{holds}}.{{/holds}}
look_not_in_view: You cannot see {{at}} from where you are{{#near}}. What you can see: {{near}}{{/near}}.
look_nowhere: Nothing says where you are right now. Ask whoever is running the moment.
look_who: {{tool}} looks as one person, and you play several: name the one who looks in who.{{#members}} Yours: {{members}}.{{/members}}
lived_head: What reached {{#you}}you{{/you}}{{^you}}{{who}}{{/you}}{{#scene}} in the scene {{scene}}{{/scene}}{{#day}} on {{day}}{{/day}}{{#turn}} in turn {{turn}}{{/turn}}, moment by moment{{#lines}}, a line each ({{tool}} with part lived and how whole gives each as it reached {{#you}}you{{/you}}{{^you}}them{{/you}}){{/lines}}:
lived_item: - {{when}}{{#where}}, {{where}}{{/where}}: {{text}} [{{id}}]{{#taken}} (taken in){{/taken}}
lived_none: Nothing reached {{#you}}you{{/you}}{{^you}}{{who}}{{/you}}{{#scene}} in the scene {{scene}}{{/scene}}{{#day}} on {{day}}{{/day}}{{#turn}} in turn {{turn}}{{/turn}}.
lived_needs: lived is gone over by scene, day or turn: name one.{{#scenes}} The latest scenes: {{scenes}}.{{/scenes}}
