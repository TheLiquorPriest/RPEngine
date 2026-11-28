---
description: The sentences the Assistant's connections tools answer with (connections_list, connection_test, connection_default, connection_set, connection_remove, connection_tag_check). A tool's answer is data from RPE and these lines, filled with that data. One line per name, a name, a colon, then its text. Change the words freely. Delete a line and that answer is given with no words.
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
refused: RPE did not do it, and nothing was changed: {{why}}
