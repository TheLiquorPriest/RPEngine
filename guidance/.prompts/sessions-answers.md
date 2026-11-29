---
description: The sentences the Assistant's sessions tools answer with (sessions_list, session_read, session_close, session_reopen, session_compact, session_uncompact, session_measurements, session_measurement). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
sessions_listed: {{n}} {{#one}}session{{/one}}{{^one}}sessions{{/one}}, in the order they were opened{{#more}}; `next` is the id to give as `after` for the rest{{/more}}.
sessions_none: This chat has no session yet.
session_read: Session {{session}} ({{kind}}, {{state}}) has played {{turns}} {{#one}}turn{{/one}}{{^one}}turns{{/one}}. Its next turn would carry what the data gives for the carry mode {{carry}}; it has {{compactions}} {{#oneCompaction}}compaction{{/oneCompaction}}{{^oneCompaction}}compactions{{/oneCompaction}}.
session_closed: Session {{session}} is closed as the user's own change{{#changed}}: the change {{change}} in the story record, which session_reopen takes back{{/changed}}{{^changed}}. The story record held no open scene to close, so only the session closed{{/changed}}.
session_reopened: Session {{session}} is open again{{#taken}}, and the change {{change}} is taken back{{/taken}}.
session_compact_asked: Compaction of session {{session}} is asked for: it runs at the session's next turn, the Author first given its chance to save what it wants kept.
session_compact_already: Compaction of session {{session}} was asked for already: it runs at the session's next turn.
session_compact_nothing: There is nothing to compact in session {{session}} yet. It has played {{turns}} turns, and the newest {{kept}} are always kept as they were (the setting `compaction.keepTurns`), so a compaction waits until more than {{kept}} of its turns have no summary. Nothing was changed.
session_uncompacted: Undoing the compaction {{compaction}} of session {{session}} was asked of RPE; the session's compactions now stand as the data gives them ({{n}}).
measurements_none: RPE keeps no report of the session measurement.
measurements_listed: {{n}} {{#one}}report of the session measurement is{{/one}}{{^one}}reports of the session measurement are{{/one}} in the data{{#more}}; name {{next}} as `after` to read on{{/more}}{{^more}}, and it ends there{{/more}}.
measurement_needed: Nothing was read: give id, the report's id.
measurement_read: The report {{id}} of the session measurement is in the data.
read_outline: What is at {{#at}}{{at}}{{/at}}{{^at}}the top{{/at}} is {{size}} characters, more than one answer holds: the data gives its outline; read further into it with `at`, or in pieces with `offset`.
read_piece: Characters {{from}} to {{to}} of {{size}}; the data gives where to read on.
read_bad_pointer: The pointer {{at}} cannot be read: {{why}}
read_nothing_at: The answer holds nothing at {{at}}.
refused: RPE did not do it, and nothing was changed: {{why}}
