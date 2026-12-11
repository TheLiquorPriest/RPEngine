---
description: order as the model is told it - keeping something ordered and owed until it is received, and what each of its arguments is.
doing: keeping an order
arguments:
  who: "Who orders, by name or id."
  what: "What is ordered, in words, or a catalog type with qty."
  qty: "How many."
  from: "From whom, by name or id."
  due: "When it is due, in story time: a date and time, or a span from now."
  amount: "What it costs, in the world's main coin."
  paid: "true when it is paid now; false, or left out, when it is owed until it comes."
  receive: "In place of the rest: an order's id, to receive it. The goods are made, or moved where they already are things of the world, and what was owed is paid."
  at: "With receive: where the goods are put. Left out, with who ordered them."
  source: "Where it comes from: from is prose, lore, author, gm, character, player, default or improvised; lore, message and roll cite an entry, a message or a roll by id."
  trial: "true tries the call: the answer says what it would do, and nothing is kept. A name makes the call in your trial of that name, where it stands on the calls made in it before, and nothing of it is staged until the trial is kept."
---
Keeps an order: who ordered what, from whom, when it is due, and whether it is paid now or owed. It falls due like anything else the world arranges, and is listed then for whoever moves the clock. A second call with receive takes it in: it makes the goods or moves them, and pays what was owed. The answer gives the order's id.
