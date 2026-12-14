---
description: cast_update's guide as the model reads it on need - what a call keeps and is answered with, and each operation with its fields and a worked call.
---
# cast_update: the guide

## What a call does

Casting, growth, history, relationships, knowledge, notes and filing belong to this turn: if the turn is swiped or deleted, they go with it, and so do the secrets their knowledge made theirs. The sources and the base stand outside turns, and every version of the base is kept.

The answer gives each operation's number, its op, the character and the id it wrote under, with the secrets knowledge made theirs and those it let go, a bound source's title, and the sources a base is older than; given as a receipt, it leaves what each operation wrote and how that part of the record now stands to the file it names.

## Every operation

- `operations`: The operations, written in order, in one write.
- `op`: The operation: cast, bind, base, growth, history, relationship, away, knowledge, note or filed.
- `who`: The character, by id or a name that singles them out. Where two share a name, use the id. Name the member of a group whose record you mean, not the group. To add someone new, include a `cast` operation with their name and `as` in the same call. It can come before or after the other operations for them.
- `source`: Where it comes from (not for bind or base): its kind alone (prose, lore, author, gm, character, player, default or improvised), or an object with the kind in from. lore, message and roll cite an entry, message or roll by id.
- `precision`: How exact what you write is: exact, approximate, vague or unknown.
- `standing`: How sure what you write is: established, proposed or assumed.
- `near`: true, on an operation that adds a person to the cast or gives them something of their past (cast, base, history, knowledge): it writes nothing, and answers what the cast, the lore, the story's record and the chat already hold near it. Without it the write is made, and the answer carries the same list.
- `drop`: growth, history, relationship, knowledge, note: true to strike it; say why. (bind, away and filed: below.)
- `why`: With drop: why it goes.

A call of several operations:

```json
{"operations": [
  {"op": "cast", "who": "Bram", "as": "supporting", "line": "The innkeeper of the Gilded Hart."},
  {"op": "bind", "who": "Bram", "entry": "e-112", "defines": "background"},
  {"op": "base", "who": "Bram", "seed": "An innkeeper who keeps his head down.", "background": "Born in the inn's cellar."},
  {"op": "relationship", "who": "Bram", "with": "Wren", "text": "She pays on time.", "trust": 40},
  {"op": "knowledge", "who": "Bram", "text": "The reeve's seal has a chipped corner.", "how": "He saw it on the letter."}
]}
```

## The operations

### cast

- `as`: principal, supporting or extra. For someone cast already it may be left out to change only their group or parked mark; their casting stands as it is.
- `person`: the world's person this character is, by name or id, when the world spells their name otherwise or two people share it. Left out, the one their name finds is kept.
- `line`: who they are, in one line. All an extra has.
- `group`: the group they belong to, by its name, whose ensemble's session plays them all (a household, a crew). Name a group for what its members share, never as a person is named. null takes them out of their group.
- `parked`: true to park a principal: their session rests and nothing wakes it until it is false again.
- `why`: why this casting. With drop: why it goes.

```json
{"op": "cast", "who": "Bram", "as": "supporting", "line": "The innkeeper of the Gilded Hart."}
```

### bind

- `card`: the character card's id in Lumiverse.
- `persona`: the persona's id in Lumiverse.
- `entry`: the lore entry's id, as the lore map shows it.
- `memory`: their entity's id in Lumiverse's memory.
- `defines`: which side of them the source defines (background, appearance, voice).
- `drop`: true to take the source away.

```json
{"op": "bind", "who": "Bram", "entry": "e-112", "defines": "background"}
```

### base

- `seed`: who they are, in two lines.
- `soul`: what drives them, and what they will not do.
- `inner_voice`: how they think, and how they talk to themselves.
- `background`: where they come from.
- `appearance`: how they look.
- `lines`: lines of their own, as they say them: how they speak.

```json
{"op": "base", "who": "Bram", "seed": "An innkeeper who keeps his head down.", "background": "Born in the inn's cellar."}
```

### growth

- `id`: the entry to change, by its id. Leave it out to add one.
- `text`: how they have changed from their base.
- `cause`: what caused the change.
- `accept`: true to accept a change a character's reflection proposed, by its id; false to set it back to proposed.
- `drop`: true to strike it; say why.

```json
{"op": "growth", "who": "Bram", "text": "He no longer hides from the reeve's men.", "cause": "Wren stood up for him."}
```

### history

- `id`: the entry to change, by its id. Leave it out to add one.
- `text`: what happened to them, as their story tells it.
- `beats`: the ids of the story's beats it comes from. Each is checked against the story record; one the record does not hold is answered with the nearest beats and not linked.
- `drop`: true to strike it; say why.

```json
{"op": "history", "who": "Bram", "text": "He handed Wren the sealed letter.", "beats": ["b-12"]}
```

### relationship

- `with`: the person it is toward, by name or id. A character or the world's person it names is followed through a rename.
- `text`: how they feel about the person, in their voice.
- `trust`: from -100 to 100 by default (the scale is a setting), when useful. A value past it is kept and said to be past.
- `warmth`: the same scale, when useful.
- `respect`: the same scale, when useful.
- `fear`: the same scale, when useful.
- `drop`: true to strike it; say why.

```json
{"op": "relationship", "who": "Bram", "with": "Wren", "text": "She pays on time.", "trust": 40}
```

### away

- `whereabouts`: where a principal who is out of view is, in your words.
- `place`: the place of the world it is at, by name or id.
- `names`: the people, places or things of the world it names, by name or id.
- `intention`: what it means to do, in your words.
- `until`: the story time the intention is meant for (a time of day, a part of the day, a date, or a span like two hours).
- `played_to`: the story time their life out of view has been played to, read as until is.
- `drop`: true when the principal is back in view.

```json
{"op": "away", "who": "Odile", "whereabouts": "Across the square.", "place": "Market Square", "names": ["Bram"], "intention": "Find a buyer for the satchel.", "until": "in two days"}
```

### knowledge

- `id`: the entry to change, by its id. Leave it out to add one.
- `text`: one short statement of what they know.
- `how`: how they learned it.
- `secret`: a secret the lore marks that they hold, by the id the lore map shows. It is theirs from now on, as when a perception names it; given in place of another, the other is theirs no longer, unless other knowledge of theirs still gives it. A new entry needs text, a secret, or both.
- `told_by`: of a secret: who told them, by name or id; left out, they found it out themselves. Named as themselves, it is kept as first hand and said.
- `learned`: how they came by it: authored, witnessed, told, inferred or guessed. Left out, of a secret: told when someone told them, else witnessed.
- `belief`: what they take it to be: true, false or uncertain. Left out, of a secret: true.
- `sure`: how sure they are, from 0 to 1. Left out, of a secret: the setting cast.secretConfidence.
- A statement carried from an earlier build holds these as that build kept them, and `kept_from` (whom they keep it from) where it kept one.
- `about`: the people, places, things, quests or quest stages of the world it is about, by name or id (a stage as quest:<id>/<stage>). Each is kept by its reference, so the record follows it through a rename; a name the world does not hold is kept as you wrote it and answered with the nearest.
- `drop`: true to strike it; say why. Struck knowledge of a secret takes the secret back from them, unless other knowledge of theirs still gives it.

```json
{"op": "knowledge", "who": "Bram", "text": "The reeve's seal has a chipped corner.", "how": "He saw it on the letter."}
```

### note

- `id`: the note to change, by its id. Leave it out to add one.
- `text`: the note, in your words: what to keep in mind about them that has no other place on their record.
- `about`: what the note is about, in a few words.
- `drop`: true to strike it; say why.

```json
{"op": "note", "who": "Bram", "text": "Answers slowly when asked about the cellar.", "about": "the cellar"}
```

### filed

- `files`: the old mind files carried over from the earlier build that have been filed into the record, by name (core.md), and the notes the older minds pack kept of the character (minds). From then on their agent is no longer given them; they stay on the record. A character's own agent marks its files itself as it puts its record in order (`remember`, `filed`); this operation is for a character no agent plays, and for a file the story's side files (one about the character's arc, into its history).
- Marking `minds` also carries what the older pack held that the character knows into its knowledge, a row for each statement, and closes the plans that pack still held open for it. The answer says how many of each.
- `drop`: true to mark the files not filed again, so their agent is given them once more. It takes back neither the knowledge carried nor the plans closed.

```json
{"op": "filed", "who": "Bram", "files": ["core.md", "minds"]}
```
