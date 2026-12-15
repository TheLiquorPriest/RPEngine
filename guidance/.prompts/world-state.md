---
description: The layout of the world's state, and the words of every line of the world's tree, wherever it is shown - the spot of a beat or a table (world:spot, and world_query with spot), the turn's folder, world_query, and the world's state whole for a definition that still asks for it. For a spot it lays the spot whole with its map and who and what is in it; each level above it once, in a line with its own values; what is inside or beside it, a line each with the call that opens it; what falls due there; the open business that names someone there; what is promised there, with what is settled, what is owed and the call that delivers it; and what was improvised there and nobody has looked at since. Each part of the layout appears only when there is something in it; take a part out, or move it, and the view follows. Its first part names the reality the scene is in, and appears only where the chat holds more than one. On a person's line, away marks a traveller. Where the last place is known and visible, lastPlace names it. It tells where the person was, never where they went. Someone removed from play has gone alone. Each line below words one kind of line; change the words freely, and a kind whose line is deleted is not shown. An agent given the scene or what is due by name (world:scene, world:due) when nothing is in it is given that part with the line horizon_none or due_none. The GM's view of what falls due ends with the lines world_step, reality_rests and reality_runs where they hold.
lines:
  level_world: '{{#name}}{{name}} {{/name}}[{{id}}] (world){{#reflection}} — {{parts}}{{/reflection}}{{^reflection}} — nothing is recorded in it yet{{/reflection}}{{#opens}} [opened by world_query at {{ref}}]{{/opens}}'
  level_place: '{{name}} [{{id}}] (place){{#reflection}} — {{parts}}{{/reflection}}{{#opens}} [opened by world_query at {{ref}}]{{/opens}}'
  level_entity: '{{name}} [{{id}}] ({{what}}{{#worn}}, worn{{/worn}}{{#equipped}}, equipped{{/equipped}}{{#on}}, on it{{/on}}{{#away}}, away{{#lastPlace}}, last seen at {{lastPlace}}{{/lastPlace}}{{/away}}{{^away}}{{#gone}}, gone{{/gone}}{{/away}}){{#reflection}} — {{parts}}{{/reflection}}{{#opens}} [opened by world_query at {{ref}}]{{/opens}}'
  level_groups: 'Groups [{{id}}] (groups){{#reflection}} — {{parts}}{{/reflection}}{{#opens}} [opened by world_query at {{ref}}]{{/opens}}'
  level_elsewhere: 'Elsewhere [{{id}}] (not in any place){{#reflection}} — {{parts}}{{/reflection}}{{#opens}} [opened by world_query at {{ref}}]{{/opens}}'
  reflection_people: '{{n}} {{#one}}person{{/one}}{{^one}}people{{/one}}{{#notable}} ({{names}}){{/notable}}'
  reflection_things: '{{n}} {{#one}}thing{{/one}}{{^one}}things{{/one}}'
  reflection_places: '{{n}} {{#one}}place{{/one}}{{^one}}places{{/one}}'
  reflection_groups: '{{n}} {{#one}}group{{/one}}{{^one}}groups{{/one}}'
  reflection_records: '{{n}} {{#one}}record{{/one}}{{^one}}records{{/one}}'
  reflection_open: '{{n}} open'
  reflection_due: '{{#n}}{{n}} due{{/n}}{{#more}}more than one due{{/more}}, the soonest in {{after}} minutes ({{kind}})'
  reflection_changed: 'changed turn {{turn}}'
  reflection_note: 'note: {{text}}'
  value: '· {{key}}: {{#value}}{{value}}{{/value}}{{^value}}none{{/value}}{{#paused}} (the clock is paused for this scene){{/paused}}{{#system}} ({{system}}{{#from}}, from {{name}}{{/from}}){{/system}}{{^system}}{{#from}} (from {{#world}}the world{{/world}}{{^world}}{{name}}{{/world}}){{/from}}{{/system}}{{#improvised}} (improvised{{#by}} by {{by}}{{/by}}){{/improvised}}{{#facts}}{{#turn}} — {{#precision}}{{precision}}, {{/precision}}turn {{turn}}{{/turn}}{{/facts}}'
  fact: '· {{key}}: "{{value}}" ({{#precision}}{{precision}}, {{/precision}}{{#standing}}{{standing}}, {{/standing}}turn {{turn}}) [{{id}}]'
  map: '{{text}}'
  horizon_words: '{{text}} (on the horizon in your own words: nothing in the world is called that)'
  on_the_way: '{{who}} is on the way to {{to}}{{#after}}, arriving in {{after}} minutes{{/after}}'
  due: '{{#when}}{{when}}{{/when}}{{^when}}in {{after}} minutes{{/when}}: {{kind}}{{#where}} at {{where}}{{/where}}{{#who}}, {{who}}{{/who}}{{#what}} ({{what}}){{/what}}'
  fell_due: '{{#when}}{{when}}{{/when}}{{^when}}{{ago}} minutes ago{{/when}}: {{kind}}{{#where}} at {{where}}{{/where}}{{#who}}, {{who}}{{/who}}{{#what}} ({{what}}){{/what}}'
  fell_left: '{{left}} of the {{total}} that fell due {{#one}}has{{/one}}{{^one}}have{{/one}} no change recorded for {{#one}}it{{/one}}{{^one}}them{{/one}}:'
  due_none: 'Nothing falls due in the next {{minutes}} minutes of story time.'
  due_scene: 'Due in the scene'
  due_around: 'Due in the places beside it'
  due_beyond: 'Due elsewhere'
  horizon_none: 'Nothing is at hand: no place, person or thing is on the horizon.'
  quest: '{{label}} [{{id}}] ({{kind}}): {{stage}}{{#owner}}, {{owner}}''s{{/owner}}{{#improvised}} (improvised{{#by}} by {{by}}{{/by}}){{/improvised}}{{#turn}} — {{#precision}}{{precision}}, {{/precision}}{{#standing}}{{standing}}, {{/standing}}turn {{turn}}{{/turn}}{{#way}}. {{#fails}}It fails here by its own condition, and its failing way leads to {{to}}{{/fails}}{{^fails}}What moves it on to {{to}} has happened{{/fails}}: nothing moves it but a call, world_apply with {{call}} and your reason as why{{/way}}'
  changed: '{{lane}}: {{n}} {{#one}}change{{/one}}{{^one}}changes{{/one}}{{#ops}} ({{list}}){{/ops}}{{#clock}} ({{parts}}){{/clock}}{{#touched}}, to {{names}}{{/touched}}{{#by}}, by {{names}}{{/by}}{{#unapplied}}; {{unapplied}} did not apply{{/unapplied}}'
  changed_his: '{{lane}}: {{n}} {{#one}}change{{/one}}{{^one}}changes{{/one}} of the player''s own{{#ops}} ({{list}}){{/ops}}{{#clock}} ({{parts}}){{/clock}}{{#touched}}, to {{names}}{{/touched}}{{#unapplied}}; {{unapplied}} did not apply{{/unapplied}}'
  changed_none: '{{lane}}: nothing changed'
  clock_paused: 'the clock paused for this scene'
  clock_resumed: 'the clock running again'
  realism: 'Realism: {{preset}}{{#standing}} ({{standing}}: the shipped defaults, which nobody chose){{/standing}}. Levels (0 off, 1 narrative, 2 simple, 3 detailed, 4 simulation): money {{money}}, gear {{gear}}, vehicles {{vehicles}}, cast life {{castlife}}, relationships {{relationships}}, space {{space}}, calendar {{calendar}}, weather {{weather}}, sheets {{sheets}}.'
  unsettled_fact: '{{at}}: {{key}}: "{{value}}" ({{#precision}}{{precision}}, {{/precision}}{{#standing}}{{standing}}, {{/standing}}{{#improvised}}improvised{{#by}} by {{by}}{{/by}}, {{/improvised}}turn {{turn}}) [{{id}}]'
  unsettled_value: '{{at}}: {{key}}: {{#value}}{{value}}{{/value}}{{^value}}none{{/value}} ({{#precision}}{{precision}}, {{/precision}}{{#standing}}{{standing}}, {{/standing}}{{#improvised}}improvised{{#by}} by {{by}}{{/by}}, {{/improvised}}turn {{turn}})'
  unsettled_change: '{{#clock}}{{parts}}{{/clock}}{{^clock}}{{op}}{{/clock}}{{#turn}}, turn {{turn}}{{/turn}}{{#between}}, between turns{{/between}}{{#by}}, by {{by}}{{/by}}{{#about}}, about {{names}}{{/about}}{{^applied}}, not applied{{/applied}}{{#improvised}}, improvised{{/improvised}}{{#reports}}: {{parts}}{{/reports}}{{^clock}} — {{value}}{{/clock}}'
  unsettled_code: '{{code}}{{#values}} {{values}}{{/values}}'
  unsettled_stopped: '{{#clock}}{{parts}}{{/clock}}{{^clock}}{{op}}{{/clock}}{{#turn}}, turn {{turn}}{{/turn}}{{#between}}, between turns{{/between}}{{#about}}, about {{names}}{{/about}}, no longer applies: {{codes}}{{^clock}} — {{value}}{{/clock}}'
  unsettled_hold: '{{kind}}: {{#things}}{{names}}{{/things}}{{#fix}}; the tidy would {{parts}}{{/fix}}'
  fix_move: 'move {{item}} to {{to}}'
  fix_wear: 'take {{item}} off {{who}}'
  fix_label: 'mark {{item}} as {{size}}'
  fix_own: 'give {{item}} back to its owner {{owner}}'
  fix_grant: 'let {{who}} hold {{item}}'
  fix_merge: 'merge {{drop}} into {{keep}}'
  left_out: '… and {{n}} more, left out to keep this within its budget (world_query opens any level)'
  folded: '· holds {{names}} — {{tokens}} tokens, not shown here; world_query opens it'
  left_out_uncounted: '… and more, not counted, left out to keep this within its budget (world_query opens any level)'
  walk_stopped: 'The engine stopped following {{from}} at {{at}}: {{setting}} lets it go {{limit}} steps, so what lies past it is not counted.'
  place_chain_stopped: 'What {{place}} takes from the places above it stops at {{at}}: {{setting}} lets it reach {{limit}} places up.'
  place_since: '· since — {{value}} ({{key}}; turn {{turn}}{{#time}}, {{time}}{{/time}}{{#beat}}; beat {{id}}{{#text}}: "{{text}}"{{/text}}{{#message}}, message {{message}}{{/message}}{{/beat}}{{#precision}}; {{precision}}{{/precision}}{{#standing}}; {{standing}}{{/standing}}{{#source}}; source {{source}}{{/source}}) [{{id}}]'
  place_feature: '· feature — {{value}} ({{key}}; turn {{turn}}{{#time}}, {{time}}{{/time}}{{#beat}}; beat {{id}}{{#text}}: "{{text}}"{{/text}}{{#message}}, message {{message}}{{/message}}{{/beat}}{{#precision}}; {{precision}}{{/precision}}{{#standing}}; {{standing}}{{/standing}}{{#source}}; source {{source}}{{/source}}) [{{id}}]'
  place_access: '· access — {{value}} ({{key}}; turn {{turn}}{{#time}}, {{time}}{{/time}}{{#beat}}; beat {{id}}{{#text}}: "{{text}}"{{/text}}{{#message}}, message {{message}}{{/message}}{{/beat}}{{#precision}}; {{precision}}{{/precision}}{{#standing}}; {{standing}}{{/standing}}{{#source}}; source {{source}}{{/source}}) [{{id}}]'
  place_fixture: '· fixture — {{name}}, at {{at}}, {{size}} squares'
  place_zone: '· zone — {{name}}, covering {{squares}} squares'
  place_entry: '· entry — {{audience}}{{#from}} (set by {{from}}){{/from}}'
  place_door: '· door — at {{at}}, {{state}}'
  place_light: '· light — {{light}}'
  place_more: '· … {{n}} more of its {{part}}; {{ask}} reads the rest'
  place_none: '· {{part}} — nothing is recorded'
  place_base: '· base — {{text}}{{#world}} (the world''s own words){{/world}}{{#older}} (older than an entry bound to the place, which has changed since){{/older}}{{#by}} (written by {{by}}){{/by}}'
  place_source: '· source — {{entry}} defines its {{aspect}}{{#title}}: {{title}}{{/title}}{{#gone}} (Lumiverse holds no such entry){{/gone}}{{#newer}} (changed since the base was drawn){{/newer}}'
  place_way: '· way — {{to}} [{{id}}], direction {{dir}}{{#modes}}; by {{mode}}: {{minutes}} minutes{{#km}}, {{km}} km{{/km}}{{/modes}}{{#laid}}; laid in this chat{{/laid}}'
  place_adjoining: '· adjoining — {{name}} [{{id}}] ({{how}})'
  spot_above: '{{name}} [{{id}}] ({{what}}){{#values}}: {{values}}{{/values}}{{#opens}} [opened by world_query at {{ref}}]{{/opens}}'
  spot_beside: '{{name}} [{{id}}] ({{how}}){{#reflection}} — {{parts}}{{/reflection}}{{#promised}} — promised, not yet built{{/promised}} [opened by world_query at {{ref}}]'
  spot_grouped: '{{n}} {{#people}}people{{/people}}{{^people}}things{{/people}} {{where}} [opened by world_query at {{ref}}]'
  spot_holds: '· holds {{n}} {{#one}}thing{{/one}}{{^one}}things{{/one}}{{#kinds}} ({{kinds}}){{/kinds}} [opened by world_query at {{ref}}]'
  spot_none: 'No place is kept for {{for}} yet: nothing has been staged for it.'
  promised: '{{name}} [{{id}}] ({{what}}){{#for}}, made for {{for}}{{/for}} — settled: {{#settled}}{{settled}}{{/settled}}{{^settled}}nothing yet{{/settled}}; owed: {{owed}}; world_apply with {{call}} delivers it'
  promised_mark: ' (promised: {{owed}} is owed)'
  world_step: 'The world''s own step is taken (offscreen.world): pass the turn''s time with step world, which moves everyone with a routine.'
  world_step_off: 'The world''s own step is not taken.'
  reality_rests: '{{name}} ({{reality}}){{#clock}}, its clock at {{clock}}{{/clock}}: no principal stands in it, and it rests.'
  reality_runs: '{{name}} ({{reality}}){{#clock}}, its clock at {{clock}}{{/clock}}: no principal stands in it, and it runs: pass its time too, with the world''s step, naming it.'
keys:
  time_zone: time zone
---
{{#reality}}
The scene is in {{name}} [{{id}}], a reality of the world {{world.name}}: the world state is of that reality alone. The chat holds others, which realities lists.

{{/reality}}
{{#spot}}
### The spot{{#for}}, for {{for}}{{/for}}{{#hour}}, at {{hour}}{{/hour}}

{{spot}}
{{/spot}}
{{#spot_above}}

### Above it, each level once

{{spot_above}}
{{/spot_above}}
{{#spot_beside}}

### Inside it and beside it, a line each

{{spot_beside}}
{{/spot_beside}}
{{#promised}}

### Promised here, and not yet built

{{promised}}
{{/promised}}
{{#horizon}}
### At hand

{{horizon}}
{{/horizon}}
{{#above}}

### Above it

{{above}}
{{/above}}
{{#around}}

### Around it

{{around}}
{{/around}}
{{#outline}}

### The rest of the world, in outline

{{outline}}
{{/outline}}
{{#passed}}

### Fell due as the clock moved last turn

{{passed}}
{{/passed}}
{{#due}}

### Due

{{due}}
{{/due}}
{{#open}}

### Open business here

{{open}}
{{/open}}
{{#changed}}

### Changed last turn

{{changed}}
{{/changed}}
{{#improvised}}

### Improvised and not yet looked at

{{improvised}}
{{/improvised}}
{{#unsettled}}

### Not yet sure or applied

{{unsettled}}
{{/unsettled}}
{{#step}}

### The world's own step

{{step}}
{{/step}}
