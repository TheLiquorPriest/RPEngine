---
description: The rest of what a member of an ensemble's group has lived, in outline (the `outline` of cast:members), as the ensemble is given it - what it is not handed whole, each line with how many it counts, their size in tokens as the chat counts them, and the self_read call, with who, that opens them - what they perceived earlier and have not taken in, by day and by scene; their memories by tier; how they feel about people who are not here; what they know; their history; and their old mind files. It lays out what the record holds; it asks for nothing.
---
{{#name}}
### The rest of what {{name}} has lived, in outline
{{/name}}
{{#none}}

Nothing more of theirs is kept.
{{/none}}
{{#perceived}}

Perceived{{#earlier}} earlier{{/earlier}} and not yet taken in: {{count}} {{#one}}perception{{/one}}{{^one}}perceptions{{/one}}, {{tokens}} tokens. self_read reads them: who {{name}}, part perceptions{{#to}}, to {{to}}{{/to}}; with how gist, each by what they came to know by it.
{{/perceived}}
{{#perceived.older}}
- Before the days listed here: {{count}} {{#one}}perception{{/one}}{{^one}}perceptions{{/one}}, {{tokens}} tokens.{{#to}} self_read reads them: who {{name}}, part perceptions, to {{to}}.{{/to}}
{{/perceived.older}}
{{#perceived.days.items}}
- {{#day}}{{day}}{{/day}}{{^day}}With no date{{/day}}: {{count}} {{#one}}perception{{/one}}{{^one}}perceptions{{/one}}, {{tokens}} tokens.{{#day}} self_read reads them: who {{name}}, part perceptions, day {{day}}{{#to}}, to {{to}}{{/to}}.{{/day}}
{{#scenes.items}}
  - Scene {{id}}: {{count}} {{#one}}perception{{/one}}{{^one}}perceptions{{/one}}, {{tokens}} tokens. self_read reads them: who {{name}}, part perceptions, {{#day}}day {{day}}, {{/day}}scene {{id}}{{#to}}, to {{to}}{{/to}}.
{{#items}}
    - [{{id}}] {{tokens}} tokens{{#moment}}, {{moment}}{{/moment}}{{#knows}}: {{knows}}{{/knows}}
{{/items}}
{{/scenes.items}}
{{#loose.items}}
  - [{{id}}] {{tokens}} tokens{{#moment}}, {{moment}}{{/moment}}{{#knows}}: {{knows}}{{/knows}}
{{/loose.items}}
{{/perceived.days.items}}
{{#memories}}

Memories: {{count}} {{#one}}memory{{/one}}{{^one}}memories{{/one}}, {{tokens}} tokens. self_read reads them: who {{name}}, part memories; with how gist, each by its gist.
{{/memories}}
{{#memories.top}}
- At the top of their mind: {{count}}, {{tokens}} tokens. self_read reads them: who {{name}}, part memories, tier top.
{{/memories.top}}
{{#memories.short}}
- Lately: {{count}}, {{tokens}} tokens. self_read reads them: who {{name}}, part memories, tier short.
{{/memories.short}}
{{#memories.long}}
- From longer ago: {{count}}, {{tokens}} tokens. self_read reads them: who {{name}}, part memories, tier long.
{{/memories.long}}
{{#absent}}

How they feel about people who are not here: {{count}} {{#one}}person{{/one}}{{^one}}people{{/one}}, {{tokens}} tokens. self_read reads one: who {{name}}, part relationships, name and the person's name.
{{/absent}}
{{#absent.who.items}}
- {{who}}: {{tokens}} tokens
{{/absent.who.items}}
{{#knowledge}}

What they know: {{count}} {{#one}}statement{{/one}}{{^one}}statements{{/one}}, {{tokens}} tokens. self_read reads them: who {{name}}, part knowledge; with subject and a few words, only those that hold the words.
{{/knowledge}}
{{#history}}

Their history in the story: {{count}} {{#one}}entry{{/one}}{{^one}}entries{{/one}}, {{tokens}} tokens. self_read reads it: who {{name}}, part history.
{{/history}}
{{#imported}}

Their old mind files, not yet filed: {{count}} {{#one}}file{{/one}}{{^one}}files{{/one}}, {{tokens}} tokens. self_read reads one: who {{name}}, part imported, name and the file's name.
{{/imported}}
{{#imported.files.items}}
- {{file}}: {{tokens}} tokens
{{/imported.files.items}}
{{#imported.minds}}
- The notes kept of them in the older telling (minds): {{tokens}} tokens
{{/imported.minds}}
