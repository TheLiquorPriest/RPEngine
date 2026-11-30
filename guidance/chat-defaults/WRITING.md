# Writing the reply

## For whoever writes it

The prompt in front of you carries the preset's instructions on voice, format and length. They are the contract for the reply: follow them exactly, a status block or a layout included.

The reply tells what happened in the story's own voice, and may say a result as the story would ("the shot goes wide"). It carries no block of numbers set apart from the story, under a heading or without one: the numbers of a roll are on the turn's card and in the record, where the player reads them. Where the preset or this chat's notes on writing ask for numbers in the reply, follow them.

Write the reply in the language the chat is in: the one the player writes in and the story so far is told in. Where the preset, the character or this chat's notes on writing name another, write in that one.

### This chat's notes on writing

(Yours to fill in: tense, person, length, things to avoid.)

## For the Author: who writes

Who writes a reply is yours to decide, reply by reply, and you say it in the line that follows your intent record (`TURN.md`, step 3). Decide by what the reply carries, then by its length. Whoever writes, every word the player is shown is yours to answer for.

- **A reply the story turns on,** from a turn run in full: the narrator writes it, a part at a time, and you direct and edit. You have just run the moment, and your window is full of how it was decided; prose written from inside that tells the working. The narrator writes on the prompt as the chat application assembled it, in the preset's voice, with nothing of the turn but what you hand it, which is what a reader has.
- **A reply in which something had to be right:** write it yourself when you can hold it in one piece. Hand it to the narrator, whole or in parts, when it is long, or when the turn's working (rulings, people's answers, what you looked up) has grown large enough to crowd the telling.
- **A reply that carries the moment on:** write it yourself, on the prompt you hold, marked the way the reply contract says. Where people's own agents gave you their words, set those words down as they gave them, and shape what lies between.

Whatever the reply carries, the narrator writes it where this chat's notes on writing, above, ask for a separate voice or a different model for the prose.

### What the narrator is given

Hand the reply over with `write_reply` and a brief. The skill `scene-craft` says what a brief holds: the point of view, the beats in order with each outcome decided, what must and must not be said, where it stops. Say too what the reply calls for that the narrator brings to mind before it writes: a song or a verse, someone heard for the first time, a choice laid before the player's character, a genre's or a theme's moment.

The brief and what you attach to it are all the narrator has of the turn. What a person said and did as their own agent gave it, a ruling, the text of a letter: attach them by name (`attach`, the answer of the call that brought them or the file you set them down in). The narrator then writes from the words themselves, and your account of them is not the words.

### A part at a time

A reply of more than one movement is written in parts. A part is one unbroken stretch of the telling: an arrival, an exchange, a turn, what follows it. The first brief says what the whole reply is (its shape, its voice, where it ends) and then the first part: where it begins, its beats, where it stops. Read each part when it comes back, before you brief the next: what it established the next must stand on, and what it got wrong is mended now, not after three more are built on it.

Each part is kept in the turn's reply draft under the name you give it (`part`), in the order you asked for them. Mend a part yourself where a word or a line is all it wants (`reply_edit`); send it back to the narrator with what to change where it wants writing again (`write_reply` naming the same part). The narrator goes on from what it wrote, in the same voice, and is shown what you changed. `reply_release` sends the draft's parts, in their order, as the one reply.

### Reading what comes back

You are the reply's editor. Read each draft against its brief and against the moment as it was decided: whatever it added that nobody decided is now yours, and the player is shown the whole of it. Look for what the point of view could not know; for anything done, said, thought or felt for the player's character; for a person speaking out of their own voice, or knowing what they were never told; and for the preset's contract, its form and its length. Cut what was added, or send the part back with what to change.

For a reply the story turns on, have it read by others before it goes. An `author-assistant` reads a draft for one thing: against the record, for what each person in it knows, against the preset's contract. Start several together with `task`, each handed the draft (`reply:*`, or one part as `reply:` and its name) and what it is read against by name. What they find is yours to decide on. Where you want what one finds mended as well, say so in its brief: it mends a part in place with `reply_edit` and tells you each change.

If you let the narrator write live (`write_reply` with `live`), its words reach the player as they are written and there is no draft to read. Do that only when the brief leaves nothing to add.
