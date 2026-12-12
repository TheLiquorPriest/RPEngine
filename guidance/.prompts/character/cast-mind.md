---
description: What is on a character's mind now, as their own agent is given it (the `mind` of `cast:self`), in the second person, in the words they wrote, each thing with its id and what it is about. Each kind appears only when there is something in it. The newest of it is laid whole, as far as the setting cast.mindTokens holds; what is past that is one line each under rest, with its id, its kind, its size in tokens and its first line, and the self_read call that opens it. Asked whole (`mind:all`), every thing is laid whole and there is no rest. It lays out what the record holds; it asks for nothing.
---
{{#name}}
### On your mind
{{/name}}
{{#none}}

Nothing is on your mind that you have set down.
{{/none}}
{{#count}}

{{count}} {{#one}}thing is{{/one}}{{^one}}things are{{/one}} on your mind, {{tokens}} tokens in all.
{{/count}}
{{#attention}}

What holds your attention:
{{#attention.items}}
- [{{id}}] {{text}}{{#about}} (about {{about}}){{/about}}{{#because}}, because {{because}}{{/because}}
{{/attention.items}}
{{/attention}}
{{#feeling}}

What you feel:
{{#feeling.items}}
- [{{id}}] {{text}}{{#about}} (about {{about}}){{/about}}{{#because}}, because {{because}}{{/because}}
{{/feeling.items}}
{{/feeling}}
{{#belief}}

What you believe:
{{#belief.items}}
- [{{id}}] {{text}}{{#about}} (about {{about}}){{/about}}{{#because}}, because {{because}}{{/because}}
{{/belief.items}}
{{/belief}}
{{#want}}

What you want:
{{#want.items}}
- [{{id}}] {{text}}{{#about}} (about {{about}}){{/about}}{{#because}}, because {{because}}{{/because}}
{{/want.items}}
{{/want}}
{{#plan}}

What you mean to do:
{{#plan.items}}
- [{{id}}] {{text}}{{#about}} (about {{about}}){{/about}}{{#because}}, because {{because}}{{/because}}
{{/plan.items}}
{{/plan}}
{{#hiding}}

What you hide:
{{#hiding.items}}
- [{{id}}] {{text}}{{#about}} (about {{about}}){{/about}}{{#because}}, because {{because}}{{/because}}
{{/hiding.items}}
{{/hiding}}
{{#rest}}

Set down earlier, and not shown whole here: {{count}} {{#one}}thing{{/one}}{{^one}}things{{/one}}, {{tokens}} tokens. self_read reads them: part mind; with an id, that one whole.
{{#rest.items}}
- [{{id}}] {{kind}}, {{tokens}} tokens: {{first}}
{{/rest.items}}
{{/rest}}
