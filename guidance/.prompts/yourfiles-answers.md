---
description: The sentences the Assistant's tools over the user's files answer with (files_list, file_open, file_save, file_new, file_move, file_copy, file_delete, file_compare). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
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
