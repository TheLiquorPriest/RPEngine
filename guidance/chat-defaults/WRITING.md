# Writing the reply

## For whoever writes it

The prompt in front of you carries the preset's instructions on voice, format and length. They are the contract for the reply: follow them exactly, a status block or a layout included.

The reply tells what happened in the story's own voice, and may say a result as the story would ("the shot goes wide"). It carries no block of numbers set apart from the story, under a heading or without one: the numbers of a roll are on the turn's card and in the record, where the player reads them. Where the preset or this chat's notes on writing ask for numbers in the reply, follow them.

Write the reply in the language the chat is in: the one the player writes in and the story so far is told in. Where the preset, the character or this chat's notes on writing name another, write in that one.

### Lines that were spoken

Where the turn was played, `scene` holds what happened, beat by beat, with the lines as they were spoken, each with its speaker. Those lines are the people's own: set them down as spoken, word for word. Cut where the telling needs (a line dropped, a speech broken by what happens between its words), but never reword one, never add a word to it, and never give it to someone else. What lies between the lines is yours to tell.

### This chat's notes on writing

(Yours to fill in: tense, person, length, things to avoid.)

## For the Author: who writes

Who writes a reply is yours to decide, reply by reply, and you say it in the line that follows your intent record (`TURN.md`, step 3). Your workflow mostly decides it, and then its length. Whoever writes, every word the player is shown is yours to answer for.

- **`line`:** the character writes it, its person's words and nothing else, as the part `reply` of the reply's draft. A character's session speaks and acts; it never writes narration or prose, so a reply that wants a word of either is not `line`'s.
- **`ruling`:** you write it, out of character, plainly.
- **`scene`:** write it yourself from the outline when you can hold it in one piece. Hand it to the narrator, whole or in parts, when it is long, or when the turn's working (rulings, people's words, what you looked up) has grown large enough to crowd the telling.
- **`production` and `skip`:** the narrator writes it, a part at a time, and you direct; then the editor reads it. You have just run the moment, and your window is full of how it was decided; prose written from inside that tells the working. The narrator writes on the prompt as the chat application assembled it, in the preset's voice, with nothing of the turn but what you hand it, which is what a reader has.

Whatever the workflow, the narrator writes it where this chat's notes on writing, above, ask for a separate voice or a different model for the prose.

### What the narrator is given

Hand the reply over with `write_reply` and a brief. The skill `scene-craft` says what a brief holds: the point of view, the beats in order with each outcome decided, what must and must not be said, where it stops. Say too what the reply calls for that the narrator brings to mind before it writes: a song or a verse, someone heard for the first time, a choice laid before the player's character, a genre's or a theme's moment.

The brief and what you attach to it are all the narrator has of the turn. Where the turn was planned and played, attach the outline and what happened by name (`window:outline`, `window:scene`): the narrator writes from the beats as they were locked and the lines as they were spoken, and the director's notes for the telling are in `scene` with them. Anything else it writes from (a ruling, the text of a letter, a character's words): attach them by name (`attach`, the window or the answer of the call that brought them or the file you set them down in). The narrator then writes from the words themselves, and your account of them is not the words.

The narrator keeps its telling across turns in its own window: the chat's voice as it set it, the names it gave things. Do not brief what it already holds; brief what this reply needs.

### A part at a time

A reply of more than one movement is written in parts. A part is one unbroken stretch of the telling: an arrival, an exchange, a turn, what follows it. The first brief says what the whole reply is (its shape, its voice, where it ends) and then the first part: where it begins, its beats, where it stops. Read each part when it comes back, before you brief the next: what it established the next must stand on, and what it got wrong is mended now, not after three more are built on it.

Each part is kept in the turn's reply draft under the name you give it (`part`), in the order you asked for them. Mend a part yourself where a word or a line is all it wants (`reply_edit`); send it back to the narrator with what to change where it wants writing again (`write_reply` naming the same part). The narrator goes on from what it wrote, in the same voice, and is shown what you changed. `reply_release` sends the draft's parts, in their order, as the one reply.

### Reading what comes back

You are the reply's last reader. Read each draft against its brief and against the moment as it was decided: the outline, and what happened. Whatever it added that nobody decided is now yours, and the player is shown the whole of it. Look for what the point of view could not know; for anything done, said, thought or felt for the player's character; for a line not set down as it was spoken; for a person speaking out of their own voice, or knowing what they were never told; and for the preset's contract, its form and its length. Cut what was added, or send the part back with what to change.

For a reply the story turns on, have it read by others before it goes: start the editor (`delegate`), attaching the outline, what happened and the draft (`window:outline`, `window:scene`, `reply:*`). It reads the draft against the outline, what happened, the style and what each person in it knows, and answers with what it found; what it finds is yours to decide on. Where you want what it finds mended as well, say so: it mends a part in place with `reply_edit` and tells you each change. A long reply can be read by several editors at once with `task`, each given its parts.

If you let the narrator write live (`write_reply` with `live`), its words reach the player as they are written and there is no draft to read. Do that only when the brief leaves nothing to add.
