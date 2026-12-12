---
description: The layout of what is on a character's mind now, by kind, in the words their own agent wrote, each thing with its id and what it is about (the `mind` of `cast:self`, of `cast:members` and of a cast query). Each kind appears only when there is something in it. Given to the agent that plays the character, the newest of it is laid whole, as far as the setting cast.mindTokens holds, and what is past that is one line each under rest, with its id, its kind, its size in tokens and its first line; asked whole (`mind:all`), or read by anyone else, every thing is laid whole and there is no rest. When none of the views an agent is given by cast:self has anything in it, the none part says so. It lays out what the record holds; it asks for nothing.
---
{{#name}}
### On {{name}}'s mind
{{/name}}
{{#none}}

Nothing is recorded on their mind.
{{/none}}
{{#count}}

{{count}} {{#one}}thing{{/one}}{{^one}}things{{/one}}, {{tokens}} tokens in all.
{{/count}}
{{#attention}}

Attention:
{{#attention.items}}
- [{{id}}] {{text}}{{#about}} (about {{about}}){{/about}}{{#because}}, because {{because}}{{/because}}
{{/attention.items}}
{{/attention}}
{{#feeling}}

Feeling:
{{#feeling.items}}
- [{{id}}] {{text}}{{#about}} (about {{about}}){{/about}}{{#because}}, because {{because}}{{/because}}
{{/feeling.items}}
{{/feeling}}
{{#belief}}

Beliefs:
{{#belief.items}}
- [{{id}}] {{text}}{{#about}} (about {{about}}){{/about}}{{#because}}, because {{because}}{{/because}}
{{/belief.items}}
{{/belief}}
{{#want}}

Wants:
{{#want.items}}
- [{{id}}] {{text}}{{#about}} (about {{about}}){{/about}}{{#because}}, because {{because}}{{/because}}
{{/want.items}}
{{/want}}
{{#plan}}

Plans:
{{#plan.items}}
- [{{id}}] {{text}}{{#about}} (about {{about}}){{/about}}{{#because}}, because {{because}}{{/because}}
{{/plan.items}}
{{/plan}}
{{#hiding}}

What they hide:
{{#hiding.items}}
- [{{id}}] {{text}}{{#about}} (about {{about}}){{/about}}{{#because}}, because {{because}}{{/because}}
{{/hiding.items}}
{{/hiding}}
{{#rest}}

Set down earlier, and not shown whole here: {{count}} {{#one}}thing{{/one}}{{^one}}things{{/one}}, {{tokens}} tokens. self_read reads them: who {{name}}, part mind; with an id, that one whole.
{{#rest.items}}
- [{{id}}] {{kind}}, {{tokens}} tokens: {{first}}
{{/rest.items}}
{{/rest}}
