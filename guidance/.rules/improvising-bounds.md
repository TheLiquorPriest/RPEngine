---
description: Lays this chat's own bounds for improvising before an agent, once in its session, where the player has set any. The improvising rule is the home of what each kind is; this only says what the player set. The header says the fact; change it and the reminder follows.
title: This chat's bounds for improvising
agents: [author, co-writer, gm, co-gm, director, narrator, editor, keeper, clerk]
needs: improvising
fact: improvise.set > 0
at: run-start
repeat: once per session
---
The player has set this chat's own bounds for what may be improvised. Each stands over what the improvising rule says of its kind, and an out-of-character line in the player's message stands over both, for that message.
{{#improvise.set.boxes}}
- {{#detail}}Passing detail, which has no name and nobody comes back to{{/detail}}{{#things}}People, places and ways, things and prices{{/things}}{{#past}}What a person says of their own past that their record does not hold{{/past}}{{#lore}}What bears on the lore or on where the story is going{{/lore}}{{#commitments}}What a person takes on for later{{/commitments}}{{#facts}}Facts of the real world{{/facts}}: {{box}}.
{{/improvise.set.boxes}}

What each word asks. `free`: it is told, and nothing is recorded. `marked`: it is made and recorded as improvised, with who made it. `raised`: marked, and said to the Co-writer in a line, who weighs it before the reply goes out. `plausible`: what is plausible is told, and recorded as a guess. `looked up`: it is looked up first (the skill `research`), and recorded with where it was found. `asked`: it is put to the player; play goes on, and it stands as improvised and awaiting their word.
