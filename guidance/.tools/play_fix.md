---
description: play_fix as the model is told it - what the tool does, and what each of its arguments is.
doing: correcting the HUD or the clock
arguments:
  fix: "A HUD fix by its name, instead of entity and field: place, weather, cash or scene, as /hud/fixes in play_state shows each."
  entity: "The entity's id, for any other field the player can fix."
  field: "The field's id."
  value: "What the field should hold, in the field's type; money in minor units (2500 is 25.00)."
  time: "Instead, the clock: \"YYYY-MM-DD HH:MM\" in the world's calendar, where the point of view is; later runs the time between, earlier sets it back."
  hint: "Instead, the id of a quest log row whose next hint the player has earned."
  tell: "Whether the Author is told of it at the next turn's start; left out, the tap's own group decides."
---
Makes one of the Play page's ✎ corrections as the user's own edit: one field, or the clock, or a hint opened, recorded at once in the chat's state as theirs (a locked field is refused, and the world's rules advise against what they would turn down). It writes no message and starts no reply; the Author is told of it at the next turn's start unless the tap's group is set not to. The answer gives the id of its Undo, which play_chip_answer takes back. Give one fix at a time: a fix name or an entity and a field with a value, or the time, or the hint. Make it on the user's word, with the value they gave.
