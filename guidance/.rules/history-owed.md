---
description: Reminds the keeper, as a stretch of its work ends, when this turn closed a scene and a principal who was in it has no entry in their history for it. It comes in the turn that closed the scene and in no later one. The header says whose history counts; change it and the reminder follows. A reminder of the skill scene-end.
title: History owed for a scene that closed
agents: [keeper]
needs: skills/scene-end
fact: scene.history.owed(principal) > 0
at: run-end
repeat: once per turn
---
This turn closed a scene, and these principals who were in it have no entry in their history for it: {{scene.history.owed.names}}.
{{#scene.history.owed.held}}
- {{name}} ({{casting}}): {{scenes}}
{{/scene.history.owed.held}}
A character's history is what the record keeps for them of what they lived, and it is written when a scene closes, while the scene is in front of you. Where this turn's reply has not yet gone out, leave this for your post-reply `for: owed` pass and do not start it now. Otherwise, for each principal listed that the scene changed something for, have one entry added now, by a helper for the scene's end or yourself (`cast_update`, op `history`, naming in `beats` the beats of the scene they were part of), as the skill `scene-end` says: what they did and what was done to them, and what it changed for them, from what reached them and nothing else. A supporting character listed gets one the same way where they mattered to the scene. One the scene changed nothing for gets no entry, and is not asked for again.

When you have seen to it, end again with your line to the Author, whole: what you say last is what it reads.
