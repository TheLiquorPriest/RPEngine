---
description: item_label as the model is told it - what the tool does, and what each of its arguments is.
doing: renaming or describing a thing
arguments:
  item: "The thing."
  name: "Its new name."
  aliases: "Its other names, the whole list."
  description: "What it looks like, in a line."
  size: "pocket, hand, armful, heavy, furniture or builtin."
  specs: "A vehicle's specs, the whole list, each a label and a value; an empty list clears them."
  specs.label: "The spec's name: top speed, seats, range."
  specs.value: "Its value, in words: 120 mph, 4."
  source: "Where it comes from: from is prose, lore, author, gm, character, player, default or invented; lore, message and roll cite an entry, a message or a roll by id; an invention cites its gap_check and consent."
  precision: "How exact: exact, approximate, vague or unknown."
  standing: "How it stands: established, proposed or assumed."
  trial: "true tries the call: the answer says what it would do, and nothing is kept. A name makes the call in your trial of that name, where it stands on the calls made in it before, and nothing of it is staged until the trial is kept."
---
Renames a thing, or sets its other names, its description, its size or a vehicle's specs. The answer says what changed; given as a receipt, it leaves how the thing now stands to the file it names.
