---
description: What has reached a character since their own session last worked, as their session is given it at each stretch (the `perceived-since` of `cast:self`), in the second person, oldest first, each in full as it reached them, with its id. On a session's first stretch it is everything they have perceived and not yet taken in; after that, what was recorded since the stretch the session goes on from (since). What they missed and how far a telling can be trusted are never given here, whatever this layout says. Their session is given the newest whole, as far as the setting cast.newlyPerceivedTokens holds; the rest part lists the others, a line each by its id, its size, the moment as it was named and the lines of what they came to know by it, the newest first as far as the setting cast.outlineTokens holds, with the self_read call that opens one, and counts those it does not list with the call that reads them. A layout with no rest part is given all of it whole. It lays out what the record holds; it asks for nothing.
---
{{#name}}
### {{#since}}What has reached you since you last worked{{/since}}{{^since}}What has reached you that you have not taken in{{/since}}
{{/name}}
{{#none}}

Nothing new has reached you.
{{/none}}
{{#rest}}

Not shown here: {{count}} {{#earlier}}earlier {{/earlier}}{{#one}}perception{{/one}}{{^one}}perceptions{{/one}}, {{tokens}} tokens. self_read reads one whole: part perceptions, id and its id.
{{/rest}}
{{#rest.older}}
- Before those listed here: {{count}} {{#one}}perception{{/one}}{{^one}}perceptions{{/one}}, {{tokens}} tokens. self_read reads them: part perceptions, id {{from}}, to {{to}}.
{{/rest.older}}
{{#rest.items}}
- [{{id}}] {{tokens}} tokens{{#moment}}, {{moment}}{{/moment}}{{#knows}}: {{knows}}{{/knows}}
{{/rest.items}}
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
