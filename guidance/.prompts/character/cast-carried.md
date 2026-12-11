---
description: What a character carries toward the people here, as their own session is given it when a scene opens (the `carried` of `cast:self`), in the second person - for each person present, how you stand with them, what you want of them and what you mean to do that touches them, each in the words you wrote, with your reason where you gave one, and its id. It lays out what the record holds; it asks for nothing.
---
{{#name}}
### What you carry toward the people here
{{/name}}
{{#none}}

You carry nothing toward anyone here that you have set down.
{{/none}}
{{#people}}

Toward {{who}}:
{{#regard}}
- How you stand with them: {{regard}}
{{/regard}}
{{#wants}}
- You want: {{text}}{{#because}}, because {{because}}{{/because}} [{{id}}]
{{/wants}}
{{#plans}}
- You mean to: {{text}}{{#because}}, because {{because}}{{/because}}{{^because}} (you gave no reason){{/because}} [{{id}}]
{{/plans}}
{{/people}}
