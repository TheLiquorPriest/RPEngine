---
description: The layout of the members of an ensemble's group as its session is given them (the `cast:members` of its definition, with the views asked of each). Each member it plays now - on stage, or named in what it was handed - is under their name, with those views, each made from what that member alone may know and worded as the ensemble's own; then every other member of the group is a line, with their casting's line and how many of their perceptions wait to be taken in. When no casting names the group, the none part says so. It lays out what the record holds; it asks for nothing.
---
{{#none}}
No one is cast in this group now.
{{/none}}
{{#members.items}}

## {{name}}
{{#views}}

{{views}}
{{/views}}
{{/members.items}}
{{#others}}

## The rest of {{group}}
{{#others.items}}
- {{name}}{{#line}}: {{line}}{{/line}}{{#waiting}} ({{waiting}} {{#one}}perception waits{{/one}}{{^one}}perceptions wait{{/one}} to be taken in){{/waiting}}
{{/others.items}}
{{/others}}
