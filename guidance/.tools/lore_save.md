---
description: lore_save as the model is told it - what the tool does, and what each of its arguments is.
doing: saving a passage to lore
arguments:
  text: "An excerpt of the chat's messages to save, word for word as the chat holds it (spacing and case aside). Left out, or not found there, the chat's latest reply."
---
Saves a passage of the chat as a new lore entry in the draft of the world the chat plays, as the chat's Save to lore does: the entry's source is the message it came from, its title is its first words, and nothing is committed; the user edits it in Build. RPE writes the user's lore only on their word, so ask them first, showing them the passage that will be saved, and call this once they have said yes. A chat that plays no world is refused, and the same title twice gets a fresh id.
