---
description: The sentences the Assistant's tools over the user's files answer with (files_list, file_open, file_save, file_new, file_move, file_copy, file_delete, file_compare, file_switch, file_pin, file_preview, agent_stack, files_apply, suggestions_list, suggestion_answer). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
unavailable: The user's files are not ready to be reached from this thread: nothing was done.
refused: RPE did not do that: {{words}} Nothing was changed.
file_changed: {{words}} Its hash now is {{hash}}. Open it again, read what it holds now, and save from that.
file_gone: {{words}} List its folder to see what is there now.
files_listed: {{n}} {{#one}}entry{{/one}}{{^one}}entries{{/one}} in {{where}}{{#more}}, and the list goes on: ask again with `after` {{next}}{{/more}}{{#stopped}}; the search ran out of time and did not look everywhere{{/stopped}}.
files_empty: There is nothing in {{where}}.
search_empty: Nothing in the files matched "{{search}}".
file_opened: {{path}}, at the {{level}} level: {{unit}} {{from}} to {{to}} of {{of}}{{#more}}, and it goes on: read on from {{next}}{{/more}}. Its hash is {{hash}}; send it as `hash` when you save.
file_saved: Saved {{path}} as the user's own file at the {{level}} level. Its hash is now {{hash}}. What it held before is kept as an earlier version.{{#found}} RPH found {{n_problems}} {{#one}}thing{{/one}}{{^one}}things{{/one}} wrong in it, which the answer's data lists.{{/found}}
file_made: Made {{path}} at the {{level}} level{{#from_shipped}}, from the shipped file of its name{{/from_shipped}}{{#blank}}, blank{{/blank}}. Its hash is {{hash}}.
folder_made: Made the folder {{path}} at the {{level}} level.
file_moved: Moved {{from}} to {{path}}.{{#guidance}} RPH now reads it as {{guidance}}.{{/guidance}}
file_copied: Copied {{from}} to {{path}}.{{#guidance}} RPH reads the copy as {{guidance}}.{{/guidance}}
file_deleted: Deleted {{path}}.{{#kept}} Its earlier versions are kept; the Files page's versions list shows them.{{/kept}}{{^kept}} Its earlier versions went with it.{{/kept}}
file_switched_off: {{path}} is a shipped file, so it is not deleted: its name is switched off at the {{level}} level, and the shipped file stays.
versions_listed: {{n}} earlier {{#one}}version{{/one}}{{^one}}versions{{/one}} of {{path}}{{#gone}}, which is gone{{/gone}}, the newest first. Compare one with `at` set to its time.
versions_none: No earlier version of {{path}} is kept.
compare_shipped: {{path}} against {{shipped}}: {{added}} lines added, {{removed}} lines removed.
compare_no_shipped: No shipped file has the name of {{path}}, so there is nothing to compare it with.
compare_update: Since the user wrote {{path}}, {{n}} {{#one}}update{{/one}}{{^one}}updates{{/one}} changed the shipped file; the last at {{at}}. Taken together: {{added}} lines added, {{removed}} lines removed.
compare_no_update: No update has changed the shipped file of the name of {{path}} since the user wrote his.
compare_version: The version of {{path}} kept at {{at}} against the file as it is now{{#gone}} (it is gone, so nothing is there now){{/gone}}: {{added}} lines added since, {{removed}} lines the version had that it no longer has.
file_switched: {{path}} is switched {{#off}}off{{/off}}{{^off}}on{{/off}} {{#every}}for every chat{{/every}}{{^every}}for this chat{{/every}}. No file was changed.
file_pinned: {{#pinned}}{{path}} is pinned for {{agent}} {{#every}}in every chat{{/every}}{{^every}}in this chat{{/every}}: it is handed to {{agent}} whole at the start of each run.{{/pinned}}{{^pinned}}{{path}} is no longer pinned for {{agent}} {{#every}}in every chat{{/every}}{{^every}}in this chat{{/every}}.{{/pinned}}
part_previewed: The {{kind}} {{name}} as RPH renders it{{#drafted}}, from the text you gave{{/drafted}}. Fields with no value: {{n_missing}}. Problems found: {{n_problems}}.{{^has_text}} It does not read, so there is no text.{{/has_text}} The rest is in the data.
agent_stacked: {{agent}} gets {{n_parts}} {{#one_part}}part{{/one_part}}{{^one_part}}parts{{/one_part}} in its stack{{#of_chat}} in this chat{{/of_chat}}{{^of_chat}} at the shipped and global levels{{/of_chat}}, in order, and is handed {{n_handed}} {{#one_handed}}file{{/one_handed}}{{^one_handed}}files{{/one_handed}} whole at the start of each run.
files_applied: The opening block of session {{session}} was made afresh from the files as they stand; the next run of each agent takes it.
files_apply_none: No session of this chat is open, so there is nothing to make afresh: the next one opens with the files as they stand.
suggestions_listed: {{n}} {{#one}}suggestion{{/one}}{{^one}}suggestions{{/one}}, newest first{{#filtered}}, all {{state}}{{/filtered}}.
suggestions_none: There are no suggestions{{#filtered}} that are {{state}}{{/filtered}}.
suggestion_accepted: Accepted suggestion {{id}}: {{path}} is written as the user's own file at the {{level}} level{{#edited}}, with the text you gave in place of the agent's{{/edited}}.
suggestion_dismissed: Dismissed suggestion {{id}}: nothing was written to {{path}}.
