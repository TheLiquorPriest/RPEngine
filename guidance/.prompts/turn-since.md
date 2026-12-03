---
description: Each turn played since a head of the company last worked, as its standing session is given it at each stretch (turn:since). Turn by turn, oldest first - its reply as saved, its result as turn:result lays it (the part turn-result - the beats it opened, then its changes in each lane, of what it recorded since), and each job of the chat that ended in the turn's time, with the definition it ran as, whom it played, how it ended and its report. On the turn the session last worked in, only what came after - the reply where it went out after, what was recorded after. On a session's first stretch, and for an agent that is no session, it is every turn since the open scene began (with no scene open, this turn alone). The newest turns are whole, as far as the setting briefing.sessionSinceTokens holds; each older turn is one line, with the message chat_read reads its reply by and each job's id, which job_read reads. It lays the turns out; it asks for nothing.
---
### {{#since}}The turns since you last worked{{/since}}{{#scene}}The turns since this scene began{{/scene}}{{#now}}This turn{{/now}}
{{#none}}

No turn has replied, recorded anything or seen a job end.
{{/none}}
{{#older}}
- Turn {{turn}}{{#open}}, this turn{{/open}}{{^open}}, message {{message}}{{/open}}:{{#replied}}{{^open}} chat_read from {{message}} to {{message}} reads its reply.{{/open}}{{/replied}}{{#changes}} {{changes}} changes recorded.{{/changes}}{{#jobs}} Jobs ended: {{jobs}}; job_read reads each.{{/jobs}}
{{/older}}
{{#earlier}}

The newest turns, whole:
{{/earlier}}
{{#turns}}

#### Turn {{turn}}{{#open}}, this turn{{/open}}{{^open}}, message {{message}}{{/open}}
{{#reply}}

Its reply, as saved:

{{reply}}
{{/reply}}
{{#result}}

What it recorded:

{{result}}
{{/result}}
{{#jobs}}

The job {{job}} ({{agent}}{{#plays}}, playing {{plays}}{{/plays}}) ended: {{state}}.
{{#report}}
Its report:

{{report}}
{{/report}}
{{/jobs}}
{{/turns}}
