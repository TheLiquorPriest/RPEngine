---
description: The layout of what a character carries toward those present (the `carried` of `cast:self`, of `cast:members` and of a cast query), as it is given to their session when a scene opens - for each person present, how they regard them, what they want of them and what they mean to do that touches them, each with its reason where they gave one, and its id. It renders what is recorded and adds nothing; it asks for nothing.
---
{{#name}}
### What {{name}} carries toward those here
{{/name}}
{{#none}}

Nothing is recorded that they carry toward anyone here.
{{/none}}
{{#people}}

Toward {{who}}:
{{#regard}}
- Regard: {{regard}}
{{/regard}}
{{#wants}}
- Wants: {{text}}{{#because}}, because {{because}}{{/because}} [{{id}}]
{{/wants}}
{{#plans}}
- Means to: {{text}}{{#because}}, because {{because}}{{/because}}{{^because}} (no reason given){{/because}} [{{id}}]
{{/plans}}
{{/people}}
