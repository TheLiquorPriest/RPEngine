---
description: fight_round as the model is told it - what the tool does, and what each of its arguments is.
doing: recording a round of a fight
arguments:
  fight: "The id of the fight; left out, the one fight under way."
  actions: "What each fighter did, in the order they did it."
  actions.who: "The fighter who acted, by name."
  actions.did: "What they did, in words."
  actions.to: "Whom or what it was aimed at, by name."
  actions.result: "How it came out, in words (hit; a miss)."
  actions.harm: "What the one it was aimed at lost, as a number: it comes off the gauge the world's ruleset names for a fight's harm (its combat hp, such as HP), never a value of your own naming."
  actions.roll: "The id of the roll that decided it, from roll; the tool rolls nothing."
  source: "Where it comes from: from is prose, lore, author, gm, character, player, default or invented; lore, message and roll cite an entry, a message or a roll by id; an invention cites its gap_check and consent."
  precision: "How exact: exact, approximate, vague or unknown."
  standing: "How it stands: established, proposed or assumed."
  trial: "true tries the call: the answer says what it would do, and nothing is kept. A name makes the call in your trial of that name, where it stands on the calls made in it before, and nothing of it is staged until the trial is kept."
---
Records what each fighter did, as the story decided it, and goes on to the next turn after each; once everyone has had theirs the fight is in its next round. Nothing is chosen or rolled here: who acts, what they do and how it comes out are the call's. Harm comes off the gauge the world's ruleset names for a fight, held to its bounds, and anyone it leaves down by the ruleset's rule is marked down; in a world whose ruleset names no gauge, or for someone who has none, the harm is kept with the act and the answer says that no value changed. A fighter who acts twice in a round, who acts out of the order, or who strikes someone beyond reach on the map is recorded all the same and reported. Where the fight is on a grid that counts rounds, the rounds that pass move the clock by the grid's seconds. In a world with the tabletop rules, an attack and harm are the rules' own actions, carried out with the `world_apply` operation `act`, which record themselves into the fight; this tool is for a turn ruled in words, and a turn is recorded one way or the other. The answer gives the fight as it now stands.
