---
description: What a turn wrote before its reply, as a list (turn:staged) - the clock's moves, the rolls, the places built, where people ended, what changed hands and what was paid, each with who wrote it and the beat or table it was for. Given to the Clerk with each reply it has not recorded. It lays them out; it asks for nothing.
---
{{#none}}
Nothing was staged before this reply.
{{/none}}
{{#clock}}
- The clock: {{#moves}}{{from}} to {{to}}{{#for}} (for {{for}}){{/for}}{{#by}}, by {{by}}{{/by}}; {{/moves}}it stands at {{now}}.
{{/clock}}
{{#rolls}}
- A roll{{#for}} for {{for}}{{/for}}: {{what}}, {{result}}{{#by}}, by {{by}}{{/by}}
{{/rolls}}
{{#spots}}
- A place{{#for}} for {{for}}{{/for}}: {{name}} [{{id}}]{{#made}}, made{{/made}}{{^made}}, which stood already{{/made}}{{#promised}}; promised of it: {{promised}}{{/promised}}{{#by}}, by {{by}}{{/by}}
{{/spots}}
{{#moves}}
- {{who}}: from {{from}} to {{to}}{{#for}} ({{for}}){{/for}}
{{/moves}}
{{#ended}}
- Where they ended: {{who}} at {{where}}{{#at}}, {{at}}{{/at}}
{{/ended}}
{{#hands}}
- {{what}}: from {{from}} to {{to}}{{#how}} ({{how}}){{/how}}{{#for}}, at {{for}}{{/for}}
{{/hands}}
{{#paid}}
- Paid{{#for}} at {{for}}{{/for}}: {{payer}} to {{payee}}, {{amount}}{{#what}}, for {{what}}{{/what}}; drawn on {{account}}
{{/paid}}
{{#other}}
- {{op}}{{#about}}, about {{about}}{{/about}}{{#for}} ({{for}}){{/for}}: {{value}}{{#by}}, by {{by}}{{/by}}
{{/other}}
{{#improvised}}
- Improvised{{#by}} by {{by}}{{/by}}: {{name}} [{{id}}]
{{/improvised}}
