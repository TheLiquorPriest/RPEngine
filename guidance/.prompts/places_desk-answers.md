---
description: The sentences the Assistant's places_desk tools answer with (places_list, place_read, place_base_write). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
places_listed: {{n}} {{#one}}place of the chat {{chat}} is{{/one}}{{^one}}places of the chat {{chat}} are{{/one}} in the data{{#more}}; name {{next}} as `after` to read on{{/more}}{{^more}}, and it ends there{{/more}}.
place_read: {{place}}'s record in the chat {{chat}}{{#at}} (at {{at}}){{/at}} is in the data.
read_outline: What is at {{#at}}{{at}}{{/at}}{{^at}}the top{{/at}} is {{size}} characters, more than one answer holds: the data gives its outline; read further into it with `at`, or in pieces with `offset`.
read_piece: Characters {{from}} to {{to}} of {{size}}; the data gives where to read on.
read_bad_pointer: The pointer {{at}} cannot be read: {{why}}
read_nothing_at: The answer holds nothing at {{at}}.
place_needed: Nothing was changed: give place, the place by its id or its name.
base_needs_text: Nothing was changed: give text, the place's base in the user's words.
base_written: The base of {{place}} is written as the user's own change; the Author is told at its next start. The data gives the change and the base as it now reads.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no way to reach the Places page's functions here, so nothing was done.
