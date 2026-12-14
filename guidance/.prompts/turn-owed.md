---
description: What earlier turns still owe a lane, as its head is given it when its owed work begins (turn:owed, by lane) - every reply that lane has not recorded, oldest first; for each, the reply as it went out, its outline and its tables by name, and, by lane, what the turn staged before its reply as a list (the Clerk) or who was told and not played with what was settled for each, and what became of each thing a person took on (the keeper); and what its writer said with each part of what the part made real. Each part appears only when there is something in it. It lays them out; it asks for nothing.
---
### What the turns still owe your lane
{{#none}}

Nothing is owed: your record is up to the newest reply.
{{/none}}
{{#count}}

{{count}} {{#one}}reply is{{/one}}{{^one}}replies are{{/one}} not recorded yet, the oldest first. Record each in order, on the record as it then stands.
{{/count}}
{{#turns}}

#### Turn {{turn}}, message {{message}}{{#story_time}}, {{story_time}}{{/story_time}}

The reply on record for this turn:

{{reply}}
{{#edited}}

The saved words differ from those released. The words above are the ones saved.
{{/edited}}
{{#outline}}

Its outline: window:{{outline}}{{#tokens}}, {{tokens}} tokens{{/tokens}}.
{{/outline}}
{{^outline}}

It had no outline.
{{/outline}}
{{#tables}}
- Table {{name}}: window:{{window}}{{#beats}}, for {{beats}}{{/beats}}{{#people}}; at it: {{people}}{{/people}}{{#tokens}}, {{tokens}} tokens{{/tokens}}
{{/tables}}
{{#asked}}
- Asked alone: {{who}}{{#beat}}, for {{beat}}{{/beat}}
{{/asked}}
{{#told}}

Told and not played. What was settled for each person is in the window {{window}}, a part for each beat:
{{#beats}}
- {{beat}}: {{#settled}}window:{{window}}/{{beat}}{{/settled}}{{^settled}}nothing was settled for it{{/settled}}{{#people}}; in it: {{people}}{{/people}}
{{/beats}}
{{/told}}
{{#silent}}

Present and silent: {{silent}}.
{{/silent}}
{{#commitments}}

What a person took on, and what became of it:
{{#items}}
- {{who}}: {{what}}. {{#stands}}It stands{{/stands}}{{#put_back}}It was put back to them{{/put_back}}{{#let_go}}It was let go{{/let_go}}{{#open}}It was not settled before the reply went out{{/open}}{{#told_at_table}}; they were told at their table{{/told_at_table}}.
{{/items}}
{{/commitments}}
{{#writer_said}}

What the writer reported with each part. Check it against the reply above before recording it:
{{#parts}}
- {{part}}{{#by}} ({{by}}){{/by}}: {{said}}
{{/parts}}
{{/writer_said}}
{{#staged}}

What the turn staged before its reply:

{{staged}}
{{/staged}}
{{#promises}}

Promised in this turn:

{{promises}}
{{/promises}}
{{#begun}}

Your lane left work unfinished. Here is what the job wrote: {{begun}}.

An entry marked `unallocated` belongs to the job. It can appear under several replies. The same change ID is one change, not a payment for each reply. Match it to the journal before you count it against a particular debt. If you cannot tell which debt it paid, leave the question open and do not pay again.

Check the record and finish only what is missing. A call whose answer never came back may still have written its change.
{{/begun}}
{{/turns}}
