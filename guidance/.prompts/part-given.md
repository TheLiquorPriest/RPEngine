---
description: What the narrator is laid with each part of a reply, before the Author's brief (reply:part, by part) - the part's beats from the outline; each table of those beats by name; for each person who speaks or acts in the part how they speak, whole, and for someone told what was settled for them; each beat's hour as the GM wrote it down; and what is promised of each beat's place, as lines. Each appears only when there is something in it. It lays them out; it asks for nothing.
---
## What the part {{part}} stands on
{{#beats}}

### {{id}}{{#mark}} ({{mark}}){{/mark}}

{{text}}
{{#amended}}

Amended by the Author: {{reason}}
{{/amended}}
{{#hour}}

Its hour, as the GM wrote it down: {{hour}}
{{/hour}}
{{^hour}}

No hour was written down for it.
{{/hour}}
{{#tables}}

Played at the table window:{{window}}{{#tokens}}, {{tokens}} tokens{{/tokens}}: the lines stand there as they were said.
{{/tables}}
{{#asked}}

Asked alone: {{who}}, whose answer is attached to the brief by name.
{{/asked}}
{{#told}}

Told and not played. What was settled for each (window:{{window}}):

{{settled}}
{{/told}}
{{#promised}}

Promised of its place, and not yet built:
{{#lines}}
- {{.}}
{{/lines}}
{{/promised}}
{{/beats}}
{{#people}}

### How {{name}} speaks

{{voice}}
{{/people}}
{{#played_for}}

Played for the player's character by their understudy in this part: what {{name}} says and does at the table beyond the player's own words. Tell it as it was played; it is marked as played for them.
{{/played_for}}
