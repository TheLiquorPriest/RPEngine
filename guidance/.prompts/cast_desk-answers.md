---
description: The sentences the Assistant's cast_desk tools answer with (cast_read, cast_perceptions, cast_reword, cast_strike, cast_perception_write, cast_pin, cast_redraw, cast_bind, cast_name). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
cast_read: The cast of the chat {{chat}}{{#at}} (at {{at}}){{/at}} is in the data.
character_read: {{who}}'s record in the chat {{chat}}{{#at}} (at {{at}}){{/at}} is in the data.
read_outline: What is at {{#at}}{{at}}{{/at}}{{^at}}the top{{/at}} is {{size}} characters, more than one answer holds: the data gives its outline; read further into it with `at`, `part` and `skip`, or in pieces with `offset`.
read_piece: Characters {{from}} to {{to}} of {{size}}; the data gives where to read on.
read_bad_pointer: The pointer {{at}} cannot be read: {{why}}
read_nothing_at: The answer holds nothing at {{at}}.
perceptions_read: The perception record of {{n}} {{#one}}turn{{/one}}{{^one}}turns{{/one}} is in the data.
reword_needs_entry: Give the character's id, the entry's id and rev from cast_read, and the complete new text. Nothing changed.
reworded: The words of entry {{id}} on {{who}}'s record have changed. Read it again to see the new revision.
reword_unchanged: Entry {{id}} on {{who}}'s record already has those words. Its revision stayed the same.
strike_needs_entry: Nothing was changed: give who, the character, and id, the entry to strike, as cast_read shows it.
struck: The entry {{id}} on {{who}}'s record is struck; cast_strike with struck false takes it back. The data says what went with it.
strike_taken_back: The strike of the entry {{id}} on {{who}}'s record is taken back. The data says what stood again with it and what stayed struck.
strike_unchanged: The entry {{id}} on {{who}}'s record was in that state already, so nothing was changed.
character_needed: Nothing was changed: give who, the character, by name or id.
perception_written: The perception {{id}} of {{who}} is written as the user's own change; the Author is told at its next start. The data gives what it gave and what it struck.
perception_none: No perception of {{who}} was written or changed. The data gives the cast's own notes.
pin_one_or_other: Nothing was changed: give how large a part the character plays (`as`), or unpin, not both.
pin_needs_casting: Nothing was changed: give `as`, how large a part the character plays (principal, supporting or extra), or unpin to take its pin away.
casting_pinned: {{who}}'s casting is pinned as the user's own change; it stands over the Author's castings until the pin is taken away.
casting_set: {{who}}'s casting is set as the user's own change; the Author may change it.
pin_taken_away: The pin on {{who}}'s casting is taken away.
base_redrawn: {{who}}'s base is redrawn as the user's own change: each document that differed is the next version of its part.
bind_needs_source: Nothing was changed: give kind (card, persona, entry or memory) and ref, the source's id in Lumiverse.
source_bound: The source is bound to {{who}} as the user's own change.
source_taken_away: The source is taken away from {{who}}.
name_one_or_other: Nothing was changed: give the person, or clear, not both.
name_needs_person: Nothing was changed: give the person of the world the character is, or clear to take the reference away.
person_named: {{who}} is tied to the person of the world, as the user's own change.
person_taken_away: {{who}} is no longer tied to a person of the world.
unchanged: {{who}}'s record was in that state already, so nothing was changed. The data gives the cast's own notes.
refused: RPE did not do it, and nothing was changed: {{why}}
not_given: RPE gave no way to reach the Cast page's functions here, so nothing was done.
