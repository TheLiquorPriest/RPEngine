---
description: What a character has perceived and not yet taken in, as their own agent is given it (the `unprocessed-perceptions` of `cast:self`), in the second person, oldest first, each in full as it reached them, with its id. What they missed and how far a telling can be trusted are never given here, whatever this layout says. It lays out what the record holds; it asks for nothing.
---
{{#name}}
### What you have perceived and not yet taken in
{{/name}}
{{#batch}}

{{#done}}You have taken in every perception of the batch {{from}}..{{to}}.{{/done}}{{^done}}The batch {{from}}..{{to}}: {{count}} of its perceptions not yet taken in, oldest first.{{/done}}
{{/batch}}
{{#none}}

Nothing has reached you that you have not taken in.
{{/none}}
{{#waiting}}

Not shown here: {{count}} {{#earlier}}earlier {{/earlier}}{{#one}}perception{{/one}}{{^one}}perceptions{{/one}}, {{tokens}} tokens, still to be taken in. self_read reads them whole: part perceptions, id {{from}}, to {{to}}.
{{/waiting}}
{{#perceptions.items}}

[{{id}}]{{#moment}} {{moment}}{{/moment}}{{#date}} ({{date}}){{/date}}{{#message}}, message {{message}}{{/message}}
- How much reached you: {{reach}}
{{#content}}
- What reached you: {{content}}
{{/content}}
{{#knows}}
- What you now know: {{knows}}
{{/knows}}
{{#told_by}}
- Told by {{told_by}}
{{/told_by}}
{{/perceptions.items}}
