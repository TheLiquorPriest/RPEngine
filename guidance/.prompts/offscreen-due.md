---
description: The layout of who is due off stage (offscreen:due), as the director is given it at each piece of its work - the story's clock; whether life off stage is on; each principal and supporting character out of the scene and not parked (extras only where their dial plays them), grouped by the place they are at, with their casting, group, session, whereabouts, what they meant to do and the time it is meant for, the story time their life off stage was played to (or, where it never was, when they left the scene), the story minutes not yet played, how they are played (their sheet's choice over their casting's dial; principals together or alone by place), and whether the span is short of the shortest worth playing or past the longest one table plays; and the tables off stage under way. The world's own step, and the realities where no principal stands, are the GM's with the clock, and are given to it with what falls due. It lays facts out; it asks for nothing.
---
### Who is due off stage
{{#none}}

This chat has no record yet: nobody is due.
{{/none}}
{{#clock}}

The scene's clock: {{clock}}.
{{/clock}}
{{#off}}

Life off stage is off (the setting offscreen.on): nobody is played or told off stage.
{{/off}}
{{^off}}
{{^none}}

A span shorter than {{shortest}} story minutes waits and grows{{#longest}}; one longer than {{longest}} is played as several tables, one after another{{/longest}}.
{{#nobody}}

Nobody is out of the scene and due.
{{/nobody}}
{{#places}}

#### {{#where}}At {{where}}{{/where}}{{#unplaced}}Somewhere not recorded{{/unplaced}}{{#reality}} ({{reality}}){{/reality}}{{#together}}: principals together{{/together}}
{{#people}}
- {{name}} ({{casting}}{{#group}}, group {{group}}{{/group}}{{#session}}, session {{session}}{{/session}}): {{#played}}played by their session, at a table{{/played}}{{#told}}told: the Co-writer settles it in a few lines{{/told}}{{#engine}}the world's own step alone, which the GM takes with the clock{{/engine}}{{#off}}not played{{/off}}{{#by_sheet}}, as their sheet says{{/by_sheet}}.
{{#unrecorded}}
  - Nothing is recorded of where they are or since when: ask the keeper to record it before they are seated.
{{/unrecorded}}
{{#whereabouts}}
  - Whereabouts: {{whereabouts}}
{{/whereabouts}}
{{#intention}}
  - Meaning to: {{intention}}{{#until}} (by {{until}}){{/until}}
{{/intention}}
{{#from}}
  - {{#played_to}}Played to {{from}}{{/played_to}}{{#left}}Left the scene at {{from}}, never played since{{/left}}{{#minutes}}: {{minutes}} story minutes not yet played{{/minutes}}{{#short}}, short of the shortest worth playing{{/short}}{{#long}}, past the longest one table plays: {{scenes}} tables in order{{/long}}.
{{/from}}
{{/people}}
{{/places}}
{{#scenes}}

#### Tables off stage under way
{{#items}}
- Job {{job}} ({{state}}, {{agent}}){{#message}}, started at message {{message}}{{/message}}{{#brief}}: {{brief}}{{/brief}}
{{/items}}
{{/scenes}}
{{/none}}
{{/off}}
