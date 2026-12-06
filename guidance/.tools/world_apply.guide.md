---
description: "world_apply's guide as the model reads it on need - what a call does and is answered with, and each operation with each argument it takes and a worked call. Each operation is a heading ### op (its one line), and each argument a line - `name`: what it is; docs/operations.md reads them by name."
---
# world_apply: the guide

## What a call does

Given as a receipt, the answer does not say again a value you sent (the thing that changed names its key under as_sent), and leaves each one's lane and how things now stand to the file it names.

A thing that move, place, give, wear or store names with no recorded name near it is made where the one who acts is. Words that name nothing are kept as your words. A thing spawned at, in or on words that name nothing is made where its owner is, else at the scene's place, as assumed; with neither, the call is refused.

act applies the outcome's effects as the action defines them, sets the activity it starts with its end and meets what that activity meets at that end; a requirement of the action that does not hold is said, and the action is carried out all the same. An act under the world's tabletop rules answers with what the rules worked out, each number with its parts; one taken by a fighter in a fight under way is recorded into the fight and spends what it costs of their turn. Its own time is given in the answer and does not pass: pass_time passes it. An act the call cannot carry out is answered with what its action takes and a call with a value of each.

## Every operation

- `operations`: The operations, applied in order. A later one may name what an earlier one made.
- `source`: Where it comes from (horizon takes none). lore, message and roll cite an entry, message or roll by id; an invention cites its gap_check and consent.
- `precision`: How exact what you write is: exact, approximate, vague or unknown.
- `standing`: How sure what you write is: established, proposed or assumed.

A scene set from nothing in one call (an island, a kitchen on it, two people there, a lamp):

```json
{"operations": [
  {"op": "place", "kind": "place", "name": "Gull Skerry", "source": {"from": "prose", "message": "m-1"}},
  {"op": "place", "kind": "place", "name": "Keeper's kitchen", "at": "Gull Skerry", "source": {"from": "prose", "message": "m-1"}},
  {"op": "spawn", "kind": "person", "name": "Ada Lorne", "at": "Keeper's kitchen", "source": {"from": "prose", "message": "m-1"}},
  {"op": "spawn", "kind": "person", "name": "Tobin Lorne", "at": "Keeper's kitchen", "source": {"from": "prose", "message": "m-1"}},
  {"op": "spawn", "name": "Oil lamp", "at": "Keeper's kitchen", "source": {"from": "prose", "message": "m-1"}}
]}
```

## The operations

### move (go somewhere, others along)

- `who`: who or what goes.
- `to`: the place.
- `with`: others who go along.
- `square`: the square on the map, [column, row] from 1 at the top left as the map prints it.
- `near`: who or what to stand beside on the map.
- `zone`: a zone of the place's map.
- `why`: the reason, kept with the change.

```json
{"op": "move", "who": "bram", "to": "market_square", "with": ["odile"], "source": {"from": "prose", "message": "m-0012"}, "standing": "established"}
```

### place (set a thing down or pick it up; or make a place)

- `what`: the thing, or the person. Leave it out, and give a name, to make a place.
- `at`: the place (a place made with place: the place it is inside).
- `on`: what it is set on, a table or shelf.
- `by`: who picks it up.
- `square`: the square on the map, [column, row] from 1 at the top left as the map prints it.
- `near`: who or what to stand beside on the map.
- `zone`: a zone of the place's map.
- `why`: the reason, kept with the change.
- `name`: the name of the place made.
- `kind`: making a place: place (a place of this world's own, inside another or in none; needs only its name), or room, spot or venue (made in play inside a place, which at gives).
- `in`: making a place: the place it is inside, as at.
- `sources`: the lore entries the place comes from, each an entry id or {entry, aspect}, the aspect of the place it defines (its layout, its history).
- `description`: what the place is and looks like, its base; the same as base.
- `base`: what the place is and looks like, its base, written in the same call it is made in and drawn against the entries in sources. Lore stays the authority for what it defines: a base older than an entry bound to the place is marked so.
- `fields`: its sheet values, or a place's own fields, as field: value.
- `owner`: who owns it.

```json
{"op": "place", "what": "lantern", "on": "table", "source": {"from": "prose", "message": "m-0013"}}
```

### give (a thing passes between people)

- `what`: the thing.
- `to`: who receives it.
- `from`: who gives it.
- `how`: handed, lent, returned, given, sold, traded or stolen. Given, sold and traded change whose it is.
- `until`: when a loan ends.
- `why`: the reason, kept with the change.

```json
{"op": "give", "what": "knife", "from": "wren", "to": "bram", "how": "lent", "until": "2031-03-02 08:00", "source": {"from": "prose", "message": "m-0014"}}
```

### wear (put on, ready, take off)

- `what`: the thing.
- `who`: who wears it.
- `off`: true to take it off.
- `slot`: ready, or a slot such as holster, sheath or back.

```json
{"op": "wear", "what": "cloak", "who": "wren", "off": true, "source": {"from": "prose", "message": "m-0015"}}
```

### store (put into something, or back where it is kept)

- `what`: the thing, or the person.
- `in`: what it goes into (a bag, drawer, vehicle, room).
- `away`: true to put it back where it is kept.
- `driving`: true when a person put into a vehicle drives it.
- `why`: the reason, kept with the change.

```json
{"op": "store", "what": "knife", "in": "satchel", "source": {"from": "prose", "message": "m-0016"}}
```

### pay (money and goods)

- `who`: who pays.
- `to`: who is paid (none: no one in the world).
- `amount`: how much, in the world's main coin.
- `for`: what it was for.
- `goods`: what was bought, paid and handed over as one change.
- `qty`: how many.
- `reason`: purchase, gift, bribe, fine, loss, wage or debt.
- `method`: cash, card, credit, debit, charge, checking, savings, account, or the payer's own account or card by id or exact name.
- `world_terms`: true to add the economy's own sums, as assumed changes.

```json
{"op": "pay", "who": "wren", "to": "bram", "amount": 3, "for": "a room for the night", "goods": "Cask of cider", "reason": "purchase", "source": {"from": "prose", "message": "m-0018"}}
```

### pass_time (the clock moves on; what accounts and jobs arrange for the span, pay and bills, happens and is recorded, and the rest that falls due is listed for you to decide)

- `minutes`: how many minutes.
- `seconds`: how many seconds.
- `rounds`: rounds of a fight on a room grid, counted in seconds; leave it out on a map that does not.
- `for`: how long, in words.
- `until`: until when: YYYY-MM-DD HH:MM, a time of day (22:00, noon), or words (two days).
- `at`: the scene it passes at: a place, or someone or something there; left out, where the point of view is.
- `target`: where a skip of time the player asked for from a sheet goes, as it was pressed: {"type": "day_part", "dayPart": the part's id}, {"type": "shift"} (their next shift), {"type": "commitment"}, {"type": "arrival"} (the end of the trip they are on), {"type": "interrupt"} (to the first time something the player set to stop a skip comes due, by their own settings or by interrupts; where nothing does within the next week the clock stands and the answer says so), {"type": "at", "at": a clock reading}, or {"type": "duration", "minutes": n}.
- `routine`: false when the player holds their character where the story has them over a skip they asked for, so where their own routine would put them is not listed; true, it is. Left out on an operation whose source is the player, the press of a skip the turn was told decides it; else it is listed.
- `interrupts`: what the player set to stop a skip they asked for, as class: stop, note or ignore (an object, empty for none changed from their own settings). Given, the clock stops where the first thing of a class set to stop falls due, and what a class set to ignore is not listed. Left out on an operation whose source is the player, what the press of a skip the turn was told set is read; else no setting of theirs is applied.
- `step`: how much of the world runs over the span. books, the default: the clock moves, and only what the world's own records arrange happens (pay, bills, standing payments); the rest that falls due is listed for you to record. world: the world's whole step runs over the span, as a timelapse runs it: its processes, everyone through their routines (the player's character too on a skip the player asked for, or with routine true), the rules of each part of the day and of each day, and its tracks, all recorded. It stops where something of a kind set to stop comes due (interrupts) or at the world's unit cap, and the answer says what ran and where the clock stands.

```json
{"op": "pass_time", "for": "two hours", "at": "thornbury", "source": {"from": "prose", "message": "m-0017"}}
```

### set (a value on someone, something, a place or the time)

- `at`: someone, something, a place, or world for the time.
- `key`: the value's name (hp, mood; time on the world).
- `value`: the new value.
- `add`: a number to add (negative to take away). A gauge such as hit points is held to its bounds, and the answer says what was asked past them.

```json
{"op": "set", "at": "bram", "key": "hp", "add": -4, "source": {"from": "gm", "roll": "c-41"}, "precision": "exact"}
```

### fact (a statement; about a place, one part of its record)

- `about`: who, what or place it is about.
- `key`: your own key; the same key replaces.
- `value`: the statement.
- `replaces`: the id of a standing fact this one replaces.
- `part`: about a place: the part of its record the fact belongs to: since (what the story changed there), feature or access (who may enter and how it stands). Left out, a plain fact.
- `beat`: the id of the story's beat that caused it, kept with the fact.

```json
{"op": "fact", "about": "wren", "key": "coin", "value": "spent most of what she had", "precision": "vague", "source": {"from": "prose", "message": "m-0019"}}
```

### quest (a quest moves)

- `quest`: the quest, secret, puzzle or agenda.
- `open`: to open one, its kind: quest, secret, puzzle or agenda.
- `stage`: the stage a quest the world built moves to (the one it stands on, to call that one); the stage called, for a quest opened in play.
- `outcome`: met or failed: how the stage a move leaves went, with why, or the stage named when the quest stands on it or was opened in play.
- `why`: the reason, kept with the change.
- `reveal`: true to show the player.
- `show`: what the player may see of it: all, none, a list of stage ids, or default to leave it as the quest itself has it.
- `close`: how it ended (met, failed, or in a word of your own), with the reason in why; reopen opens it again.
- `objective`: what it is.
- `matters`: why it matters.
- `stakes`: its stakes.
- `rewards`: its rewards.
- `thread`: the id of its thread in the story record.
- `stages`: a list, each {stage, label, condition, after}, after being the stage it follows.
- `who`: who it involves, by name.
- `where`: where it involves, by name.
- `things`: the things it involves, by name.
- `unbind`: true with who, where or things takes those off it.

A quest the world defines takes only its stages, show and close: what else you send it is left out and said.

```json
{"op": "quest", "quest": "errand", "stage": "done", "outcome": "met", "why": "The letter reached the warden's hand.", "reveal": true, "source": {"from": "prose", "message": "m-0020"}}
```

### relate (how someone regards another)

This is the world's own regard, which its rules read for the people it moves by them: who calls on whom, an invitation, a favour. How someone the cast holds with a session of their own feels about a person is theirs to say, in their relationship; `cast_query` (part `relationships`) reads it, and it is not moved from here. Nothing copies one into the other.

- `who`: whose regard changes.
- `to`: whom they regard.
- `axis`: the regard that changes (trust, liking); leave it out for all.
- `change`: how much, up or down.
- `why`: the reason, kept with the change.

```json
{"op": "relate", "who": "bram", "to": "wren", "axis": "trust", "change": 10, "why": "She kept his secret.", "source": {"from": "prose", "message": "m-0021"}}
```

### spawn (someone or something is made)

- `name`: its name.
- `kind`: person (or the world's own kind), item, container, or a vehicle or group kind.
- `at`: the place.
- `in`: the place or holder it is made in.
- `on`: what it is set on, a table or shelf.
- `tier`: a person's tier among the world's tiers; left out, the bestiary row's.
- `fields`: its sheet values, as field: value.
- `bestiary`: a bestiary row to take the sheet from.
- `type`: a thing's catalog type.
- `class`: a vehicle's class.
- `qty`: how many.
- `owner`: who owns it.
- `description`: what it is and looks like; left out, the bestiary row's.
- `why`: the reason, kept with the change.

```json
{"op": "spawn", "name": "Gate guard", "bestiary": "town_guard", "at": "market_square", "source": {"from": "default"}, "standing": "assumed"}
```

### horizon (what the next turn needs)

- `list`: the list the next turn needs: places, people and things by name, or place:<id> / entity:<id>; else your own words. An entry may be {at, depth}: how many levels of it the world state prints, a whole number or full. The scene is always printed in full.

horizon takes no source.

```json
{"op": "horizon", "list": ["common_room", {"at": "market_square", "depth": 1}, "odile"]}
```

### act (one of the world's actions is carried out: eat, sleep, org_admit, or any other that world_query at ruleset lists)

- `action`: the action, by its id.
- `who`: who takes the action; left out, the player's character.
- `params`: the action's own arguments, as name: value: a person, thing or place by name; an amount in the world's main coin; a list of words or ids, read as if joined by commas; a list or object the argument holds (payment tiers), as it is.
- `outcome`: the outcome you ruled, one of the action's own; left out, an action of one outcome takes it, one with a check has its check rolled by the world's rules, and one of the tabletop rules' works its outcome out itself.

```json
{"op": "act", "action": "eat", "who": "Mara", "params": {"minutes": 30}, "source": {"from": "prose", "message": "m-0412"}}
```
