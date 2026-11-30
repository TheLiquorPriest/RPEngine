---
description: The layout of a turn that stopped before it finished, as the Assistant is given it by name when it tries such a turn first (turn:halted(<turn>), "Let the Assistant try first"). The turn, why it stopped (`is.<cause>`, one of failed, stopped, limit and restart) and when; the error as it was given (its code, the provider's own words, what broke the last call and after how many tries, a refusal's category and the connection of its last try; `refused` where the provider refused the request under its own policy); the limit it reached; the work that stands (the lead's calls, minutes, tokens sent and written, characters of the reply that went out); the lead's definition, connection, model and effort; the points its work can go back to, each a call with its time and the tools it called; `rebuilt` where its work is rebuilt without the lead's thinking; the file of the turn's folder that keeps the refused request whole; the last records of its trace as facts, each its kind, the agent and its fields as JSON; what the lead's last call held, part by part, in tokens; the user's connections; and the connection named for refused calls. With the turn not kept to go on with, the none part says so. It lays the facts out; it asks for nothing.
---
{{#none}}
This turn is not kept to go on with: it did not stop before it finished, or its work is no longer kept.
{{/none}}
{{^none}}
Turn: {{turn}}
Stopped: {{#is.failed}}a call failed after its tries{{/is.failed}}{{#is.stopped}}it was stopped{{/is.stopped}}{{#is.limit}}it reached a limit{{/is.limit}}{{#is.restart}}RPE restarted while it ran{{/is.restart}}, at {{at}}
{{#error}}
Error: {{code}}{{#failure}}; the last call: {{failure}}, after {{tries}} tries{{/failure}}{{#category}}; its category: {{category}}{{/category}}{{#connection}}; its last try on {{connection}}{{/connection}}
{{#detail}}
In its own words: {{detail}}
{{/detail}}
{{/error}}
{{#refused}}
The provider refused the request under its own policy.
{{/refused}}
{{#limit}}
Limit: {{limit}} per {{per}}, {{value}} of {{max}}
{{/limit}}
{{#work}}
Work kept: {{calls}} calls of the lead, {{minutes}} minutes, {{tokensIn}} tokens sent, {{tokensOut}} written; {{shown}} characters of the reply went out
{{/work}}
{{#lead}}
Lead: {{definition}}, on {{connection}}, model {{model}}{{#effort}}, effort {{effort}}{{/effort}}
{{/lead}}
{{#rebuilt}}
Its work is rebuilt without the lead's thinking.
{{/rebuilt}}
{{#kept}}
The refused request, kept whole in the turn's folder: {{kept}}
{{/kept}}
Points it can go back to:
{{#points}}
- Call {{call}}, at {{at}}: {{tools}}
{{/points}}
Last records of its trace:
{{#events}}
- {{seq}} {{kind}}{{#agent}} ({{agent}}){{/agent}}: {{facts}}
{{/events}}
What the lead's last call held:
{{#window}}
- {{part}}{{#name}} {{name}}{{/name}}: {{tokens}} tokens
{{/window}}
Connections of the user's:
{{#connections}}
- {{name}} ({{id}})
{{/connections}}
{{#fallback}}
Connection named for refused calls: {{fallback}}
{{/fallback}}
{{/none}}
