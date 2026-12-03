---
description: The layout of who is due off-screen (offscreen:due), as the gm lane is given it at each stretch - the scene's clock; whether off-screen life is on; each principal and supporting character out of the scene and not parked (extras only where their dial plays them), grouped by the place they are at, with their casting, group, session, whereabouts, intention and the time it is meant for, the story time their life off-screen was played to (or, where it never was, when they left the scene), the story minutes not yet played, how they are played (their sheet's choice over their casting's dial; principals together or alone by place), and whether the span is short of the shortest worth playing or past the longest one scene plays; the off-screen scenes under way; each reality where no principal stands, with its clock and whether it rests or runs; and whether the world's own step is taken. Each line appears only when there is something to show. It lays out what the store, the cast and the jobs hold, and decides nothing.
---
### Who is due off-screen
{{#none}}

This chat has no record yet: nobody is due.
{{/none}}
{{#clock}}

The scene's clock: {{clock}}.
{{/clock}}
{{#off}}

Off-screen life is off (the setting offscreen.on): nobody is played, told or stepped off-screen.
{{/off}}
{{^off}}
{{^none}}

A span shorter than {{shortest}} story minutes waits and grows{{#longest}}; one longer than {{longest}} is played as several scenes, one after another{{/longest}}.
{{#nobody}}

Nobody is out of the scene and due.
{{/nobody}}
{{#places}}

#### {{#where}}At {{where}}{{/where}}{{#unplaced}}Somewhere not recorded{{/unplaced}}{{#reality}} ({{reality}}){{/reality}}{{#together}}: principals together{{/together}}
{{#people}}
- {{name}} ({{casting}}{{#group}}, group {{group}}{{/group}}{{#session}}, session {{session}}{{/session}}): {{#played}}played by their session{{/played}}{{#told}}told in a few lines{{/told}}{{#engine}}the world's step alone{{/engine}}{{#off}}not played{{/off}}{{#by_sheet}}, as their sheet says{{/by_sheet}}.
{{#unrecorded}}
  - Nothing is recorded of where they are or since when: record it with cast_update away first.
{{/unrecorded}}
{{#whereabouts}}
  - Whereabouts: {{whereabouts}}
{{/whereabouts}}
{{#intention}}
  - Meaning to: {{intention}}{{#until}} (by {{until}}){{/until}}
{{/intention}}
{{#from}}
  - {{#played_to}}Played to {{from}}{{/played_to}}{{#left}}Left the scene at {{from}}, never played since{{/left}}{{#minutes}}: {{minutes}} story minutes not yet played{{/minutes}}{{#short}}, short of the shortest worth playing{{/short}}{{#long}}, past the longest one scene plays: {{scenes}} scenes in order{{/long}}.
{{/from}}
{{/people}}
{{/places}}
{{#scenes}}

#### Off-screen scenes under way
{{#items}}
- Job {{job}} ({{state}}, {{agent}}){{#message}}, started at message {{message}}{{/message}}{{#brief}}: {{brief}}{{/brief}}
{{/items}}
{{/scenes}}
{{#realities}}

#### Realities where no principal stands
{{#items}}
- {{name}} ({{reality}}){{#reality_clock}}, its clock at {{reality_clock}}{{/reality_clock}}: {{#rest}}it rests{{/rest}}{{#engine}}it runs: pass its time with the world's step{{/engine}}.
{{/items}}
{{/realities}}

{{#world_engine}}The world's own step is taken: pass each turn's time with step world.{{/world_engine}}{{#world_off}}The world's own step is not taken.{{/world_off}}
{{/none}}
{{/off}}
