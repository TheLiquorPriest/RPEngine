---
description: The sentences the Assistant's docs tools answer with (docs_search, docs_read). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
docs_found: {{n}} {{#one}}section{{/one}}{{^one}}sections{{/one}} of the {{matched}} that match, best first, ranked by BM25 over each section's heading (its words count three times) and text, with words such as "the" left out and plurals, -ing and -ed taken off{{#more}}; {{more}} more matched than are given{{/more}}. Each is named by its document and heading and says which set it is from (`rpe`: RPE's, `harness`: the harness's, `lumiverse-user` and `lumiverse-developer`: Lumiverse's), and docs_read reads it by them.
docs_none: No section of the documents searched matches "{{query}}". Try other words, or a name as the documents write it.
docs_words_needed: Give a few words to look for: two letters or more each, and not only words such as "the" or "how". Nothing was searched.
docs_listed: {{n}} documents: {{rpe}} of RPE's, {{harness}} of the harness's, {{lumiverseUser}} of Lumiverse's user guides and {{lumiverseDeveloper}} of its developer docs. Name one as `doc`, and a section of it as `heading`.
docs_read: {{doc}}{{#section}}, the section {{heading}}{{/section}}: lines {{from}} to {{to}} of {{of}}{{#more}}; read on from line {{next}}{{/more}}.{{#same}} {{sameCount}} headings of the document have these words, and the first is read: name the whole trail of the one wanted.{{/same}}
docs_no_doc: No document is named {{doc}}. The data lists the documents there are, by the names docs_read takes.
docs_ambiguous: More than one document ends with {{doc}}: {{candidates}}. Name one of them whole.
docs_no_heading: {{doc}} has no heading {{heading}}. The data gives the headings of it that come nearest.
docs_past_end: {{doc}} has {{of}} lines to read, and line {{from}} is past them.
docs_lumiverse_not_set: Lumiverse's own docs were not searched: the setting `docs.lumiverseFolder` is not set. Set to the folder Lumiverse's code is in (the one that holds user-docs and developer-docs), it makes Lumiverse's docs searchable here, read from its files and never from the network.
docs_lumiverse_missing: Lumiverse's own docs were not searched: the setting `docs.lumiverseFolder` names {{folder}}, which holds no user-docs/docs and no developer-docs/docs.
