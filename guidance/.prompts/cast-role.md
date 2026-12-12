---
description: The layout of how a character stands in the company (the `role` view) - its casting, the group it belongs to, the standing session that plays it (its own, or its group's ensemble; an extra has none, and whoever leads the table voices it), whether it is parked, how its sheet says it is played off-screen (where the sheet says nothing, its casting's dial holds), and whether it may answer as the reply, which shows only where the setting cast.line is on and the player trusted it on its sheet. Given in the briefing for those on stage, and by cast:stage(role) to the gm, the keeper and a referee. Each line appears only when there is something to show; when none of the views an agent is given has anything in it, the none part says so. It lays out what the cast and the sheet hold; it asks for nothing.
---
{{#name}}
### {{name}}'s role

{{/name}}
{{#none}}
Not in the cast.
{{/none}}
{{#casting}}
- Cast as {{casting}}.{{#line}} {{line}}{{/line}}
{{/casting}}
{{#group}}
- Group: {{group}}.
{{/group}}
{{#session}}
- Played by the session {{session}}{{#ensemble}}, with the others of its group{{/ensemble}}.
{{/session}}
{{#voiced}}
- No session of its own: whoever leads the table voices it.
{{/voiced}}
{{#parked}}
- Parked: its session rests and is not woken.
{{/parked}}
{{#offscreen}}
- Off stage, as its sheet says: {{offscreen}}.
{{/offscreen}}
{{#answers}}
- May answer as the reply: the player trusts it, so its own words may go out as the reply.
{{/answers}}
