---
description: What has been written to the story record since a head of the company last worked, as its standing session is given it at each stretch (story:since). Turn by turn, oldest first, each write in order - the item's part and id, whether the write opened it, closed it, dropped it or put it back as it stood, and the fields it set, as JSON; an overlay on a lore entry with its note. One that did not take effect is marked, and so is one a job or the player made. On a session's first stretch, and for an agent that is no session, it is what was written since the open scene began (with no scene open, this turn alone). The newest turns are whole, as far as the setting briefing.sessionSinceTokens holds; each older turn is one line, with the messages story_query reads its items by. It lays the writes out; it asks for nothing.
---
### {{#since}}What the story record has had written since you last worked{{/since}}{{#scene}}What the story record has had written since this scene began{{/scene}}{{#now}}What the story record has had written this turn{{/now}}
{{#none}}

Nothing has been written to the story record.
{{/none}}
{{#older}}
- Turn {{turn}}{{#open}}, this turn{{/open}}{{^open}}, message {{message}}{{/open}}: {{count}} {{#one}}write{{/one}}{{^one}}writes{{/one}}{{#parts}} ({{parts}}){{/parts}}.{{#reads}} story_query from {{from}} to {{to}} reads them.{{/reads}}
{{/older}}
{{#earlier}}

The newest turns, whole:
{{/earlier}}
{{#turns}}

#### Turn {{turn}}{{#open}}, this turn{{/open}}{{^open}}, message {{message}}{{/open}}
{{#writes}}
- {{#overlay}}Lore entry {{entry}}, {{#lifted}}overlay lifted{{/lifted}}{{^lifted}}overlaid{{/lifted}}{{#note}}: {{note}}{{/note}}{{/overlay}}{{^overlay}}{{part}} {{item}}{{#new}}, opened{{/new}}{{#closed}}, closed{{/closed}}{{#dropped}}, dropped{{/dropped}}{{#restored}}, put back as it stood{{/restored}}{{#value}}: {{value}}{{/value}}{{/overlay}}{{#refused}} (did not take effect){{/refused}}{{#job}} (by the job {{job}}){{/job}}{{#player}} (by the player){{/player}}
{{/writes}}
{{/turns}}
