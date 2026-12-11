---
description: story_record's guide as the model reads it on need - what a call keeps and is answered with, a call outside a turn, and each part with its fields and a worked call.
---
# story_record: the guide

## What a call does

Every write belongs to this turn: if the turn is swiped or deleted, its writes go with it. Messages are numbered as the story so far numbers them. The answer gives each operation's number, its op and the id it wrote under; given as a receipt, it leaves what was written and how the item now stands to the file it names.

A call made outside a turn (a job of yours, or a question put to you) writes as its own change, kept after the chat's newest reply and not given up when a turn is swiped; name the message a beat, a chapter or a scene stands at, since there is no turn's reply to leave it to, and name the turn whose record you write, since none is yours.

## Every operation

- `operations`: The operations, recorded in order, in one write.
- `op`: Required in every operation, one that changes an item by its id too: the part it writes, one of premise, chapter, scene, beat, thread, arc, player, future, canon, retcon, record or overlay.
- `id`: The item to change, by the id the record gave it, with the op of its part. Leave it out to add a new beat, thread, player note, future, canon or retcon. A chapter or scene named by no id is the current one, while it is open; once it is closed, name it by its id.
- `source`: Where it comes from: its kind alone (prose, lore, author, gm, character, player, default or improvised), or an object with the kind in from. lore, message and roll cite an entry, message or roll by id.
- `precision`: How exact what you write is: exact, approximate, vague or unknown.
- `near`: true, on an operation that adds something to the story's record (canon, thread, future, arc): it writes nothing, and answers what the record, the lore and the chat already hold near it. Without it the write is made, and the answer carries the same list.
- `standing`: future: how sure it is: established, proposed or assumed. Any other operation: how sure what you write is, as a standing.
- `who`: Names (what they name, by part, below).
- `drop`: true to strike the item from the record; say why.
- `why`: With drop: why it goes.
- `close`: false opens it again (chapter, scene, thread, future: below).

A call of several operations:

```json
{"operations": [
  {"op": "beat", "text": "Bram slides the sealed letter across the bar.", "who": ["Bram", "Wren"]},
  {"op": "thread", "id": "th-4", "state": "Wren has the letter; the seal is unbroken.", "hot": true},
  {"op": "scene", "tension": "Bram keeps glancing at the door."},
  {"op": "record", "intent": "An action: Wren takes the letter.", "decided": "Bram gives it, uneasy.", "why": "He is frightened of the sender."}
]}
```

## The parts

### premise

- `text`: what this story is.
- `tone`: its tone.
- `rules`: its rules.
- `role`: the player's role, and its limits.

```json
{"op": "premise", "text": "A smuggler's daughter keeps an inn on the border road.", "tone": "Quiet, wary, warm.", "role": "Wren, the innkeeper's ward; she cannot leave the valley."}
```

### chapter

- `new`: true to open a new one.
- `title`: its name.
- `summary`: its summary.
- `place`: where, in words.
- `time`: when, in story time, in words.
- `from`: its first message, by number; leave it out for the message this turn answered.
- `to`: its last message, by number; leave it out and it ends where the next begins, or at the reply of the turn that closed it.
- `close`: true to close it.

```json
{"op": "chapter", "new": true, "title": "The sealed letter", "summary": "A letter reaches the inn that nobody admits to sending."}
```

### scene

- `new`: true to open a new one.
- `title`: its name.
- `summary`: its summary.
- `who`: who is on stage.
- `place`: where. A place of the world, by its name or id, is tied to it; other words are kept as written.
- `time`: when, in story time, in words.
- `from`: its first message, by number; leave it out for the message this turn answered.
- `to`: its last message, by number; leave it out and it ends where the next begins, or at the reply of the turn that closed it.
- `purpose`: what it is for.
- `tension`: what pulls against what.
- `wants`: who wants what.
- `ends`: what would end it.
- `close`: true to close it.

```json
{"op": "scene", "tension": "Bram keeps glancing at the door."}
```

### beat

- `text`: what happened, as fact.
- `quests`: the quests this beat moved, by name or id. A quest of the world is tied to it; other words are kept as written.
- `who`: who is involved.
- `place`: where. A place of the world, by its name or id, is tied to it; other words are kept as written.
- `time`: when, in story time, in words.
- `message`: the message it came from, by number; leave it out for this turn's reply.
- `from`: the first message of the stretch it stands for, when it stands for more than one.
- `to`: the last message of the stretch it stands for.

```json
{"op": "beat", "text": "Bram slides the sealed letter across the bar.", "who": ["Bram", "Wren"]}
```

### thread

- `text`: the open question, the promise or the setup.
- `who`: who is involved.
- `kind`: question, promise or setup.
- `state`: where it stands now.
- `stakes`: what rides on it.
- `payoff`: the payoff you intend.
- `hot`: true to hold it hot, in front of you every turn; false to let it go cold.
- `close`: true when it is paid off; say how in state.
- `by`: for something a person took on for later (a promise, a plan made with someone, a debt, an errand, a talk put off): who took it on, by name. It is then kept as theirs, and the keeper is given what became of it to tell them.
- `end`: with `by`, what became of it: `stands` (the story carries it), `put_back` (it was put back to the person, to say now what they have to say) or `let_go` (the story does not mean it). Leave it out while it is being weighed. `put_back` and `let_go` close the thread.
- `told`: with `end`: true where the person was already told at their table. Left out, the keeper tells them after the reply.

```json
{"op": "thread", "id": "th-4", "state": "Wren has the letter; the seal is unbroken.", "hot": true}
```

```json
{"op": "thread", "kind": "promise", "by": "Wren", "text": "Wren told Halse she would bring the letter to the mill before the thaw.", "stakes": "Halse waits on it, and the seal is still unbroken.", "end": "stands"}
```

### arc

- `who`: the one name whose arc it is, or plot.
- `began`: where it began.
- `stands`: where it stands now.
- `next`: where it may go.

```json
{"op": "arc", "who": "Wren", "began": "She trusted no one at the inn.", "stands": "She trusts Bram with the letter."}
```

### player

- `text`: what you learned about the player.
- `kind`: enjoys, avoids, pacing, request, or line (a line not to cross).

```json
{"op": "player", "kind": "enjoys", "text": "Slow scenes of talk at the bar."}
```

### future

- `text`: what is to happen.
- `who`: who is involved.
- `place`: where. A place of the world, by its name or id, is tied to it; other words are kept as written.
- `tier`: how it is filled when it comes: 1 played at a table by the people in it, 2 the people in it asked alone, 3 ruled by the GM and told, 4 told.
- `due`: when it falls due, in story time: a date and time (YYYY-MM-DD HH:MM), a clock time or a part of the world's day by its name, as the next time the clock shows it (22:00, noon), or a span from now (two days).
- `standing`: how sure it is: established, proposed or assumed.
- `close`: true when it has come to pass.

```json
{"op": "future", "text": "The sender comes to ask for the letter back.", "who": ["Bram"], "due": "two days", "tier": 1}
```

### canon

- `text`: what was established.
- `who`: who is involved.
- `message`: the message that established it.

```json
{"op": "canon", "text": "The inn's cellar floods every spring.", "message": 12}
```

### retcon

- `text`: what changed.
- `of`: the id of the item it corrects.
- `why`: why it changed.

```json
{"op": "retcon", "of": "b-9", "text": "The letter was sealed in green wax, not red.", "why": "The player pointed out the earlier reply."}
```

### record

A record operation writes at least one of intent, decided, why, rulings and next; its source, precision and standing go with them.

- `id`: a turn's record by the id story_query prints for it (rec: and the turn's id), the same as naming its turn.
- `intent`: what you read as the player's intent.
- `decided`: what you decided.
- `why`: why you decided it.
- `rulings`: any ruling.
- `next`: what you mean to do next.
- `turn`: the turn it is the record of, by its id or by its record's id (rec: and the turn's id); left out, this turn. A call outside any turn names the turn it writes the record of.

```json
{"op": "record", "intent": "An action: Wren takes the letter.", "decided": "Bram gives it, uneasy.", "why": "He is frightened of the sender."}
```

### overlay

- `entry`: the lore entry's id, as the lore map shows it.
- `text`: what the story has changed in the entry.

```json
{"op": "overlay", "entry": "e-112", "text": "The cellar was bricked up after the flood."}
```
