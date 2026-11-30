---
description: Tells the Author, once in a turn and as its first calls come back, when its window is larger than the header's number, so that it trims to what this turn needs before the turn's work piles on top of it. `TURN.md`, step 4, is the one home of what a turn keeps and lets go; this only reminds, and its text stands by itself, so it holds with a `TURN.md` of your own. Change the number in the header and the reminder follows.
title: A turn begun with a heavy window
agents: [author]
needs: TURN
fact: window.tokens > 100000
at: after-message
repeat: once per turn
---
Your window is {{window.tokens}} tokens, and nearly all of it was chosen before anyone had read the player's message: the lore that activated, the chat's messages, the briefing's sections, what the scene carries, the files given by name. Every call of this turn sends all of it again. You know now what this turn needs. `window` with nothing asked lists what you hold, each thing with its size; then let go, in one call, of everything this turn is not worked or written from, each with a note of what you took from it. Keep the player's newest message, what the reply is written from, and whatever you are unsure of. Nothing let go is lost: it comes back whole when you ask. See `TURN.md`, step 4.
