---
description: Warns the keeper, as a stretch of its work starts, when messages are about to leave the prompt and the story record does not cover them, so that what they hold is recorded before they go. Its text stands by itself. The header says the fact; change it and the reminder follows.
title: Messages leaving the prompt with no record of them
agents: [keeper]
fact: history.leaving.uncovered > 0
at: run-start
repeat: once per turn
---
{{history.leaving.uncovered}} messages ({{history.leaving.uncovered.range}}) are about to leave the prompt, and the story record does not cover them yet.
Once they are gone, the story knows of them only what is recorded. When you record this turn, read that range (`chat_read`) and record what it established and the record lacks: the beats in order, the threads that opened, moved or closed, what each character came to know. A long range goes to instances of yourself, a part each (`task`).
Messages that left the prompt before these and are not covered are the bootstrap job's to record, which the player starts, not yours.
