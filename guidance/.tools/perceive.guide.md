---
description: perceive's guide as the model reads it on need - what a perception keeps and is answered with, and each of its fields with a worked call.
---
# perceive: the guide

## What a call does

A perception belongs to this turn: if the turn is swiped or deleted, it goes, with what it added to their knowledge and the secrets it made theirs.

The answer gives each perception's id, the ids of the knowledge it added, the secrets it made theirs, and, for one struck or corrected, the knowledge struck with it and the secrets let go; given as a receipt, it leaves how each perception now stands to the file it names.

## The fields of a perception

- `perceptions`: The perceptions, written in order, in one write.
- `who`: The character, by id or a name that singles them out. A new perception can introduce a new witness by name, not yet cast. A correction must name the person whose perception it is.
- `id`: A perception to correct, by its id. The fields you send replace those it had: a new list of what they now know, or of the secrets they hold, strikes from their knowledge what the old one gave and the new one does not, and a secret no longer given is theirs no longer, unless other knowledge of theirs still gives it. Leave it out to write a new one.
- `message`: The number of an earlier reply this perception is of. Leave it out for this turn.
- `moment`: Which moment of the turn it belongs to, in a few words.

### What reached them

- `reach`: How much of it reached them: whole, part, told (someone told them), or none.
- `content`: What reached their senses from where they stood and what they were attending to.
- `missed`: What happened that they did not get.
- `knows`: What they now know, as short statements. Each is added to their knowledge.

### Secrets

- `secrets`: Secrets the lore marks that they now hold, by the id the lore map shows (e-112, e-112#2, w-31).
- `learned`: With secrets: how they came by them: authored, witnessed, told, inferred or guessed. Left out: told when someone told them, else witnessed.
- `belief`: With secrets: what they take them to be: true, false or uncertain. Left out: true.
- `sure`: With secrets: how sure they are, from 0 to 1. Left out: the setting cast.secretConfidence.

### Who told them

- `told_by`: Who told them, by name. Leave it out when it reached them first hand.
- `reliability`: How reliable the telling is.

### Striking one

- `drop`: true to strike the perception named by id; say why. What it added to their knowledge is struck with it, and the secrets it made theirs are theirs no longer, unless other knowledge of theirs still gives them. false to take the strike back: the knowledge it struck with it stands again and the secrets that knowledge gives are theirs again, unless they hold them now; knowledge struck apart from it stays struck, and is said.
- `why`: With drop: why it goes.

### Where it comes from

- `source`: Where the perception comes from, which is not who told it (told_by): its kind alone (prose, lore, author, gm, character, player, default or improvised), or an object with the kind in from. lore, message and roll cite an entry, message or roll by id.
- `precision`: How exact what you write is: exact, approximate, vague or unknown.
- `standing`: How sure what you write is: established, proposed or assumed.

## A table, in one call

- `table`: The table, by the name of its window (play/ and its name). Every person who was a member of it, or of a window inside it, is recorded: for each beat played there, the lines said where they were, the asides and the knots that were theirs, and what the referee said the world did. Nobody is recorded as perceiving a window they were not in.
- `played_to`: For a table off stage: the story time it was played to, marked for each person at it.

The answer says who was recorded and for which beats. Called a second time, it adds only what was said since. Where a beat was played again, what was recorded of its earlier take is replaced.

```json
{"table": "play/kitchen"}
```

## What landed otherwise, after a reply

- `landed`: Each thing that landed otherwise than it was played, in one write.
- `line`: A line that was changed or dropped, as it was said. Where the same line fits more than once, use the window and line id together, as in `play/kitchen#7`. What reached the people in that window instead takes the place of the discarded line in their account of the table.
- `window`: For something the telling added, which has no line: the window it belongs to (the table, a knot, an aside), or the person, for someone asked alone.
- `text`: How it landed, as those people could have perceived it.

```json
{"landed": [
  {"line": "I never said I would stay.", "text": "What you said came out quieter than you meant it: \"I never said I'd stay.\" She heard it."},
  {"window": "play/kitchen", "text": "As the talk died, the kettle boiled over and Ada took it off the hob."}
]}
```

## A worked call

One who saw part of a moment, and one who was told of it and came to hold a secret:

```json
{"perceptions": [
  {"who": "Bram", "moment": "Wren opens the letter", "reach": "part", "content": "From behind the bar: Wren breaks a seal and goes pale.", "missed": "What the letter says.", "knows": ["Wren had a sealed letter."]},
  {"who": "Odile", "moment": "Wren opens the letter", "reach": "told", "content": "Bram says Wren read a letter and went white.", "told_by": "Bram", "reliability": "He saw it himself.", "secrets": ["wi:vale-book:e-7:0"]}
]}
```
