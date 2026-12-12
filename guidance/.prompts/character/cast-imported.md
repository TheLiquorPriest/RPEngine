---
description: What a character carried from an older telling of the story and has not yet filed, as their own agent is given it (the `imported` of `cast:self`), in the second person - each old mind file whole, word for word, and the notes kept of them then, as they were written; past what the setting cast.importedTokens holds, the rest named with its size and the self_read call that reads it. It lays out what the record holds; it asks for nothing.
---
{{#name}}
### Your old mind files, as they were written
{{/name}}
{{#none}}

No old mind files of yours wait to be filed.
{{/none}}
{{#files.items}}

#### {{file}}

{{text}}
{{/files.items}}
{{#minds}}

#### The notes kept of you in the older telling
{{#summary}}

Summary: {{summary}}
{{/summary}}
{{#notes}}

- Note (mattered {{salience}} of 5{{#date}}, {{date}}{{/date}}): {{text}}
{{/notes}}
{{#commitments}}

- Commitment, {{kind}}, {{status}}{{#with}} (with {{with}}){{/with}}{{#due}}, due {{due}}{{/due}}: {{text}}
{{/commitments}}
{{#witness}}

- {{how}}{{#by}} from {{by}}{{/by}}{{#place}} at {{place}}{{/place}}{{#date}}, {{date}}{{/date}}: {{what}}
{{/witness}}
{{#mind}}

Your last mind then{{#date}}, {{date}}{{/date}}{{#place}}, at {{place}}{{/place}}, {{level}}:

{{monologue}}
{{#intent}}

What you meant to do: {{intent}}
{{/intent}}
{{#depiction}}

How you seemed: {{depiction}}
{{/depiction}}
{{#reactions}}
- {{.}}
{{/reactions}}
{{/mind}}
{{#knows}}

That older record also holds {{count}} {{#one}}statement{{/one}}{{^one}}statements{{/one}} of what you know. You read {{#one}}it{{/one}}{{^one}}them{{/one}} already with the rest of what you know (self_read, part knowledge); {{#one}}it is{{/one}}{{^one}}they are{{/one}} kept there for good when you mark these notes filed.
{{/knows}}
{{#plans}}

It holds {{count}} {{#one}}plan{{/one}}{{^one}}plans{{/one}} of yours still open, from then. Marking these notes filed closes {{#one}}it{{/one}}{{^one}}them{{/one}}: what you mean to do now is on your mind.
{{/plans}}
{{/minds}}
{{#listed}}

Not here: {{count}} {{#one}}file{{/one}}{{^one}}files{{/one}}, {{tokens}} tokens. self_read reads one whole: part imported, name and the file's name.
{{/listed}}
{{#listed.files.items}}
- {{file}}: {{tokens}} tokens
{{/listed.files.items}}
{{#listed.minds}}
- The notes kept of you in the older telling (minds): {{tokens}} tokens
{{/listed.minds}}
