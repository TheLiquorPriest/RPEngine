---
description: What a member of an ensemble's group carries toward the people with them, as the ensemble is given it when a scene opens (the `carried` of cast:members), under their name - for each person present, how that member stands with them, what they want of them and what they mean to do that touches them, each with their reason where they gave one, and its id. It lays out what the record holds; it asks for nothing.
---
{{#name}}
### What {{name}} carries toward the people here
{{/name}}
{{#none}}

{{name}} carries nothing toward anyone here that is set down.
{{/none}}
{{#people}}

Toward {{who}}:
{{#regard}}
- How {{name}} stands with them: {{regard}}
{{/regard}}
{{#wants}}
- Wants: {{text}}{{#because}}, because {{because}}{{/because}} [{{id}}]
{{/wants}}
{{#plans}}
- Means to: {{text}}{{#because}}, because {{because}}{{/because}}{{^because}} (no reason given){{/because}} [{{id}}]
{{/plans}}
{{/people}}
