---
description: What has reached a member of an ensemble's group since the session last worked, as the ensemble is given it at each stretch (the `perceived-since` of cast:members), under their name, oldest first, each in full as it reached them, with its id. On a first stretch it is everything they have perceived and not yet taken in; after that, what was recorded since the stretch the session goes on from (since). What they missed and how far a telling can be trusted are never given here. The newest are whole, as far as the setting cast.newlyPerceivedTokens holds; the rest part lists the others, a line each, with the self_read call that opens them. It lays out what the record holds; it asks for nothing.
---
{{#name}}
### {{#since}}What has reached {{name}} since you last worked{{/since}}{{^since}}What has reached {{name}} that they have not taken in{{/since}}
{{/name}}
{{#none}}

Nothing new has reached them.
{{/none}}
{{#rest}}

Not shown here: {{count}} {{#earlier}}earlier {{/earlier}}{{#one}}perception{{/one}}{{^one}}perceptions{{/one}}, {{tokens}} tokens. self_read reads one whole: who {{name}}, part perceptions, id and its id.
{{/rest}}
{{#rest.older}}
- Before those listed here: {{count}} {{#one}}perception{{/one}}{{^one}}perceptions{{/one}}, {{tokens}} tokens. self_read reads them: who {{name}}, part perceptions, id {{from}}, to {{to}}.
{{/rest.older}}
{{#rest.items}}
- [{{id}}] {{tokens}} tokens{{#moment}}, {{moment}}{{/moment}}{{#knows}}: {{knows}}{{/knows}}
{{/rest.items}}
{{#perceptions.items}}

[{{id}}]{{#moment}} {{moment}}{{/moment}}{{#date}} ({{date}}){{/date}}{{#message}}, message {{message}}{{/message}}
- How much reached them: {{reach}}
{{#content}}
- What reached them: {{content}}
{{/content}}
{{#knows}}
- What they now know: {{knows}}
{{/knows}}
{{#told_by}}
- Told by {{told_by}}
{{/told_by}}
{{/perceptions.items}}
