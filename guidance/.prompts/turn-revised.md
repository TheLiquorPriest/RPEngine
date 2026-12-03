---
description: The layout of the turn a revision's run revises, as it is given by name (turn:revised) and in the request that asks the revision. The player's words; the turn as it was - its reply as saved, its intent record, the beats it opened, and each change it recorded, lane by lane, its operation and value as JSON, with the id of its copy in this attempt, or marked taken out where its copy was. It lays the turn out; it asks for nothing.
---
## The turn revised ({{turn}}{{#message}}, message {{message}}{{/message}})

What the player asked changed: {{asked}}
{{#intent}}

Its intent record:

{{intent}}
{{/intent}}
{{#reply}}

Its reply, as saved:

{{reply}}
{{/reply}}
{{#beats}}
- Beat it opened: {{text}}
{{/beats}}
{{#lanes}}

Its changes in the {{lane}} lane:
{{#changes}}
- {{op}}{{#refused}}, not applied{{/refused}}: {{value}}{{#copy}} (copy {{copy}}){{/copy}}{{#gone}} (its copy was taken out){{/gone}}
{{/changes}}
{{/lanes}}
{{#none}}

It recorded no change.
{{/none}}
