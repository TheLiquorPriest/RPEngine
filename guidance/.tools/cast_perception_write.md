---
description: cast_perception_write as the model is told it - what the tool does, and what each of its arguments is.
doing: writing, correcting or striking a perception
arguments:
  who: "The character, by name or id."
  id: "A perception's id, to correct it (or, with drop, to strike it); left out, a new one is written."
  turn: "The turn a new perception is of; left out, the chat's newest."
  reach: "How much of the moment reached the character: whole (all of it), part (part of it), told (told of it by someone) or none (nothing)."
  moment: "The moment it is of, in words."
  content: "What the character perceived, in the words of the page."
  missed: "What it did not perceive of the turn."
  knows: "What the character now knows from it, one entry each; an empty list says it now knows nothing from it."
  told_by: "Who told it, where it came second hand."
  reliability: "How far it is to be trusted, in words."
  drop: "true strikes the perception named by `id`."
  why: "With a strike, why."
---
Writes a perception for a character, corrects one or strikes one, as the user's own change the Cast page makes, placed after the newest reply: it lands while a run goes on, and the Author is told of it at the next turn. A character's own agent takes its perceptions of each turn in itself; this is the user's own hand where it has not, or has got one wrong. What a perception holds is the character's, so write only what the user gave you or agreed to. The answer gives the perception's id, the knowledge it gave, and what it struck or let go; cast_read shows it on the record.
