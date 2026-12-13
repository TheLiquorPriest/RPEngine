---
description: Tells the keeper, as a stretch of its work starts, when someone on stage has a base that lacks one or more of its six parts (seed, soul, inner voice, background, appearance, lines), naming who and which parts. A character whose parts all stand is no longer named. The header says whose bases count; change it and the reminder follows.
title: A base that lacks a part
agents: [keeper]
needs: skills/casting
fact: cast.base.lacking(principal, supporting) >= 1
at: run-start
repeat: once per turn
---
These characters on stage have a base that lacks a part: {{cast.base.lacking.names}}.
{{#cast.base.lacking.lacking}}
- {{who}} ({{casting}}): {{parts}}
{{/cast.base.lacking.lacking}}
Whoever plays them is given their base at every call, and a part that is not there is a part of them nobody can play: how they look, or how they sound. Where this turn's reply has not yet gone out, leave this for your post-reply `for: owed` pass. Otherwise draw each missing part as the skill `casting` says (`cast_update`, op `base`): from their sources, binding any that are not bound yet, and from what the story has shown of them (`story_query`, `cast_query`). Where neither says, write the part in one line that says so; it then stands, and is drawn again when the story shows more. Do it after the work you were woken for; nothing waits on it.
