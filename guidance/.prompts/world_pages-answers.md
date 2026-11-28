---
description: The sentences the Assistant's world_pages tools answer with (value_history, chat_between, not_applied_read, level_systems, things_browse, thing_page, things_catalog, gm_things_list, gm_thing_page, tidy_read, tidy_leave). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
history_read: The history of {{part}} at {{level}} in the chat {{chat}}{{#at}} (at {{at}}){{/at}} is in the data.
between_read: What changed in the chat {{chat}} after the turn {{from}}{{#at}} (at {{at}}){{/at}} is in the data.
not_applied_read: What no longer applies in the chat {{chat}}{{#at}} (at {{at}}){{/at}} is in the data.
systems_read: The systems at {{level}} in the chat {{chat}}{{#at}} (at {{at}}){{/at}} are in the data.
things_read: The things of the chat {{chat}}{{#at}} (at {{at}}){{/at}} are in the data.
thing_read: The page of the thing {{thing}} in the chat {{chat}}{{#at}} (at {{at}}){{/at}} is in the data.
catalog_read: The catalog of things the chat {{chat}} offers{{#at}} (at {{at}}){{/at}} is in the data.
gm_things_read: The GM's list of the things of the chat {{chat}}{{#at}} (at {{at}}){{/at}} is in the data.
gm_thing_read: The GM's page of the thing {{thing}} in the chat {{chat}}{{#at}} (at {{at}}){{/at}} is in the data.
tidy_read: Tidy up's run of the chat {{chat}}{{#at}} (at {{at}}){{/at}} is in the data.
read_outline: What is at {{#at}}{{at}}{{/at}}{{^at}}the top{{/at}} is {{size}} characters, more than one answer holds: the data gives its outline; read further into it with `at`, or in pieces with `offset`.
read_piece: Characters {{from}} to {{to}} of {{size}}; the data gives where to read on.
read_bad_pointer: The pointer {{at}} cannot be read: {{why}}
read_nothing_at: The answer holds nothing at {{at}}.
history_needs_value: Nothing was read: give ref, the level by its tree ref, and part, the part of it.
between_needs_turn: Nothing was read: give from, a turn on the chat's path.
systems_needs_level: Nothing was read: give ref, by its tree ref or a bare id.
thing_needed: Nothing was read: give thing, the thing's id.
tidy_needs_key: Nothing was changed: give key, the finding's key as tidy_read shows it.
tidy_left: The finding {{key}} is left as it is; the data gives Tidy up's run as it now stands.
tidy_brought_back: The finding {{key}} is brought back; the data gives Tidy up's run as it now stands.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no way to reach the GM's reads of things here, so nothing was done.
