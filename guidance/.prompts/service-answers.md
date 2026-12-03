---
description: The sentences the Assistant's service tools answer with (service_status, service_log, service_diagnostics, update_check, memory_free). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
service_status: RPE {{version}} runs {{runs}}{{#service}} as the service {{unit}}{{/service}}, since {{since}}; where a restart onto a new build stands: {{restart}}. Its data folder holds {{files}} {{#oneFile}}file{{/oneFile}}{{^oneFile}}files{{/oneFile}}, {{bytes}} bytes in all, {{database}} of them the database. It is set to {{#lumiverse}}the Lumiverse at {{lumiverse}}{{/lumiverse}}{{^lumiverse}}no Lumiverse{{/lumiverse}}{{#extension}}; its extension in Lumiverse {{#registered}}holds RPE's registration{{/registered}}{{^registered}}does not hold RPE's registration: {{why}}{{/registered}}{{/extension}}{{^extension}}; how its extension stands was not given here{{/extension}}. The data gives the rest: the memory it holds, where it listens and the migrations.
service_log_listed: {{n}} {{#one}}line{{/one}}{{^one}}lines{{/one}} of RPE's log, the newest first{{#narrowed}}, those that match{{/narrowed}}; it keeps {{kept}} lines in all{{#more}}, and {{more}} more matched than are given{{/more}}.
service_log_none: No line of RPE's log matches. It keeps {{kept}} lines in all, and an older line is gone.
service_diagnostics: Chat {{chat}} has {{n}} {{#one}}line{{/one}}{{^one}}lines{{/one}} of warn or worse in RPE's log{{#more}}, {{more}} more than are given{{/more}}, and {{turns}} {{#oneTurn}}turn{{/oneTurn}}{{^oneTurn}}turns{{/oneTurn}} timed. The data gives the lines and each part of a turn with its middle, slowest and latest time.
service_diagnostics_clear: Chat {{chat}} has no line of warn or worse in RPE's log{{#timed}}; {{turns}} {{#oneTurn}}turn{{/oneTurn}}{{^oneTurn}}turns{{/oneTurn}} are timed, and the data gives each part with its middle, slowest and latest time{{/timed}}{{^timed}}, and no turn of it is timed{{/timed}}.
update_newer: RPE runs build {{running}} and knows of a newer one: {{words}}
update_none: RPE runs build {{running}} and knows of no newer one: {{words}}
memory_freed: RPE ran a full collection of its memory in {{ms}} ms: it held {{before}} bytes before and holds {{after}} now, and the objects of its heap went from {{heapBefore}} to {{heapAfter}} bytes. Where the figures fell far, the engine was slow to collect what nothing held; where they did not, something holds the memory. The data gives every figure before and after.
unavailable: RPE gave no way to read this here, so nothing was read.
refused: RPE did not do it: {{why}}
