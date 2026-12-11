---
description: story_record as the model is told it - what the tool does, its parts by name, what every operation needs, and the guide that holds each part's fields.
doing: writing the story record
arguments:
  operations.op: "Required in every operation, one that changes an item by its id too: the part it writes, one of premise, chapter, scene, beat, thread, arc, player, future, canon, retcon, record or overlay."
  operations.id: "The item to change, by the id the record gave it, with the op of its part. Leave it out to add a new beat, thread, player note, future, canon or retcon. A chapter or scene named by no id is the current one, while it is open; once it is closed, name it by its id."
  operations.near: "true, on an operation that adds something to the record (canon, thread, future, arc): it writes nothing, and answers what the record, the lore and the chat already hold near it."
  operations.source: "Where it comes from: its kind alone (prose, lore, author, gm, character, player, default or improvised), or an object with the kind in from. lore, message and roll cite an entry, message or roll by id."
---
Writes the story record, as many operations as you need in one call: the premise, chapters and scenes with their summaries, beats, threads, arcs, the player model, futures, canon, retcons, your record of the turn, and an overlay on a lore entry. Every write belongs to this turn: if the turn is swiped or deleted, its writes go with it. The answer gives each operation's number, its op and the id it wrote under. A new item this turn already holds word for word is not added a second time: the answer names the item that holds it and says it stands already, and nothing else of the call is held back for it.

Before you write a part you have not written yet, or write outside a turn, read the guide (tool_search with guide "story_record"): each part's fields and what they mean, and a worked call.
