---
description: cast_update as the model is told it - what the tool does, its operations by name, what every call needs, and the guide that holds each operation's fields.
doing: updating a character's record
arguments:
  operations.op: "The operation: cast, bind, base, growth, history, relationship, away, knowledge, note or filed."
  operations.who: "The character, by id or a name that singles them out. To add someone new, cast them by name with as in this same call."
  operations.id: "growth, history, knowledge, note: the entry to change, by its id. Leave it out to add one."
  operations.near: "true, on an operation that adds a person or something of their past (cast, base, history, knowledge): it writes nothing, and answers what the cast, the lore, the story's record and the chat already hold near it."
  operations.source: "Where it comes from (not for bind or base): its kind alone (prose, lore, author, gm, character, player, default or improvised), or an object with the kind in from. lore, message and roll cite an entry, message or roll by id."
---
Writes a character's record, as many operations as you need in one call: their casting (with their group and whether they are parked), the sources bound to them, their base, their growth, history, relationships and knowledge, the notes kept on them, and which of the files carried over from the earlier build (their old mind files and the older minds pack's notes) have been filed. Every operation names its op and who; the op cast also needs as (save to change the group or parked mark of someone cast already), relationship needs with, and filed needs files. The answer gives each operation's number, its op, the character and the id it wrote under.

Before an operation you have not made, read the guide (tool_search with guide "cast_update"): each operation's fields and what they mean, and a worked call.
