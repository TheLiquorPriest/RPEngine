---
description: The sentences the Assistant's settings tools answer with (settings_read, settings_set, switches_read). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
settings_listed: {{n}} {{#one}}setting{{/one}}{{^one}}settings{{/one}} matched, each whole, with the value in force and the level that decides it.
settings_index: {{n}} settings, each by its key, name and value, with the sections of the Settings page. Give a key, the start of keys or words to find, and each is read whole.
settings_none: No setting matches. Settings are found by their key, by the start of their keys, or by words in their names and what they do.
setting_set: {{key}} is written at the {{level}} level. It was {{was}} and is now {{now}}, decided by {{decided}}. {{effect}}.
switches_read: {{n}} {{#one}}thing that runs a command or calls out is{{/one}}{{^one}}things that run a command or call out are{{/one}} listed, in the data{{#any_waiting}}; {{waiting}} wait for the user to allow {{/any_waiting}}{{^any_waiting}}; none waits{{/any_waiting}}.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no way to read or write settings here, so nothing was done.
