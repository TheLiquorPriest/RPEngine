---
description: What comes to a character's mind in a moment, as their own agent is given it (the `what-comes-to-mind` of `cast:self`), in the second person - what is at the top of their mind, in full; recent memories that touch who and what is here; the strongest older ones, a faded one by its gist, marked faint; and how many more touch them. Each memory has its id. It lays out what the record holds; it asks for nothing.
---
{{#name}}
### What comes to mind
{{/name}}
{{#none}}

Nothing comes to mind about who and what is here.
{{/none}}
{{#top}}

At the top of your mind:
{{#top.items}}
- [{{id}}] {{text}}{{#tone}} (it felt {{tone}}){{/tone}}{{#date}} ({{date}}){{/date}}
{{/top.items}}
{{/top}}
{{#short}}

Lately:
{{#short.items}}
- [{{id}}] {{#faint}}(faint) {{gist}}{{/faint}}{{^faint}}{{text}}{{/faint}}{{#tone}} (it felt {{tone}}){{/tone}}{{#date}} ({{date}}){{/date}}
{{/short.items}}
{{/short}}
{{#long}}

From longer ago:
{{#long.items}}
- [{{id}}] {{#faint}}(faint) {{gist}}{{/faint}}{{^faint}}{{text}}{{/faint}}{{#tone}} (it felt {{tone}}){{/tone}}{{#date}} ({{date}}){{/date}}
{{/long.items}}
{{/long}}
{{#left}}

{{left.count}} more memories touch who and what is here; recall brings them back.
{{/left}}
