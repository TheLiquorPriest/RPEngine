---
description: The sentences the Assistant's connections tools answer with (connections_list, connection_test, connection_default, connection_set, connection_remove, connection_tag_check, web_provider_read). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
format: lines
---
connections_listed: {{n}} {{#one}}connection{{/one}}{{^one}}connections{{/one}}, each with whether a key is set (never the key), its model, and the agents that run on it; the default is named.
connections_none: The user has no connection yet. A connection is added, with its key, on the Connections page.
connection_unknown: No connection is named or has the id {{connection}}. connections_list gives the user's connections.
connection_works: {{name}} answered in {{ms}} ms, on the model {{model}}.
connection_failed: {{name}} did not answer ({{ms}} ms): {{error}}
connection_made_default: {{name}} is now the default connection.
connection_nothing: Nothing was changed on {{name}}: give a new `name` or a `model`.
connection_changed: {{was}} is now named {{name}}, on the model {{model}}. Its key and its sign-in are as they were.
connection_removed: {{name}} is removed, and its key with it.
tag_check_started: The tag check of {{name}} is started as the job {{job}}. Its result shows on the connection when the job has ended.
tag_check_refused: The tag check of {{name}} was not started ({{why}}); the reason is in the data.
web_none: No web search provider is set, so web_search is off. The user sets one on the Connections page.
web_set: The web search provider is {{address}}, and {{#key}}a key is kept for it{{/key}}{{^key}}no key is kept for it{{/key}}.
web_works: The web search provider answered a test search in {{ms}} ms with {{count}} {{#one}}result{{/one}}{{^one}}results{{/one}}{{#bare}}, none of which carries an excerpt{{/bare}}.
web_fails: The web search provider did not answer a test search: {{#status}}it answered {{status}}{{/status}}{{#page}}it answered with a web page where results were asked for, so its address is not that of a search that answers in JSON (a SearXNG instance answers at /search, with JSON switched on in its own settings){{/page}}{{#late}}it gave no answer within {{seconds}} seconds{{/late}}{{#unreachable}}it could not be reached{{/unreachable}}{{#moved}}it sent the search to another address, which is not followed{{/moved}}{{#other}}{{other}}{{/other}}.
refused: RPE did not do it, and nothing was changed: {{why}}
