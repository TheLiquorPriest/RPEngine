---
description: story_strike as the model is told it - what the tool does, and what each of its arguments is.
doing: striking an item of the story record
arguments:
  id: "The item's id, as story_read gives it."
  struck: "true (the default) strikes the item; false takes its strike back."
  why: "With a strike, why, in the user's words where they said."
---
Strikes an item of the story record, or takes its strike back, as the user's own change the Story page makes: a struck item is no longer read by the company, and the Author is told at its next start. Nothing is erased: the item stays on the record, struck, and this call with `struck` false stands it again. It takes out of what the Author remembers of the story, so ask the user first, naming the item, and call this once they have said yes.
