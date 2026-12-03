---
description: What has changed in the world since a head of the company last worked, as its standing session is given it at each stretch (world:since). Turn by turn, oldest first, each turn's changes to the world by the things they are about, by the names the world gives them now, each said as the turn's card says it (a change with no words kept for it as its operation and value); one that did not take effect is marked, and so is one a job or the player made. Where a turn's clock moved, the span it passed and what fell due in it, as the World page lists it, with the changes that answered each. On a session's first stretch, and for an agent that is no session, it is what changed since the open scene began (with no scene open, this turn alone). The newest turns are whole, as far as the setting briefing.sessionSinceTokens holds; each older turn is one line, naming the things it changed, which world_query reads as they stand now. It lays the changes out; it asks for nothing.
---
### {{#since}}What has changed in the world since you last worked{{/since}}{{#scene}}What has changed in the world since this scene began{{/scene}}{{#now}}What has changed in the world this turn{{/now}}
{{#none}}

Nothing has changed in the world.
{{/none}}
{{#older}}
- Turn {{turn}}{{#open}}, this turn{{/open}}{{^open}}, message {{message}}{{/open}}: {{count}} {{#one}}change{{/one}}{{^one}}changes{{/one}}{{#names}}, to {{names}}{{/names}}{{#clock}}; the clock moved{{/clock}}. world_query at any of them reads how it stands now.
{{/older}}
{{#earlier}}

The newest turns, whole:
{{/earlier}}
{{#turns}}

#### Turn {{turn}}{{#open}}, this turn{{/open}}{{^open}}, message {{message}}{{/open}}
{{#things}}
- {{#name}}{{name}}{{/name}}{{^name}}The world{{/name}}:
{{#changes}}
  - {{#words}}{{words}}{{/words}}{{^words}}{{op}}: {{value}}{{/words}}{{#refused}} (did not take effect){{/refused}}{{#job}} (by the job {{job}}){{/job}}{{#player}} (by the player){{/player}}
{{/changes}}
{{/things}}
{{#span}}
- The clock moved from {{from}} to {{to}}.
{{/span}}
{{#due}}
  - Fell due, {{label}}, {{when}}: {{words}}{{#answered}}. Answered by: {{answered}}{{/answered}}
{{/due}}
{{#due_more}}
  - More fell due in that time than are listed here.
{{/due_more}}
{{/turns}}
