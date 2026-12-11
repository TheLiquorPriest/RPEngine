---
description: Tells the Author, once the reply's draft stands and before it goes out, when something raised to the Co-writer has not been weighed, or something a person took on waits on the Author's own word. `TURN.md` is the home of what is done with each; this only reminds. The header says the fact; change it and the reminder follows.
title: Something raised is not yet weighed
agents: [author]
needs: TURN
fact: raised.waiting > 0
at: after-message
repeat: once per turn
---
The reply's draft stands, and these were raised in this turn and are not settled:
{{#raised.waiting.unweighed}}
- raised by {{by}}, not yet weighed by the Co-writer: {{what}}
{{/raised.waiting.unweighed}}
{{#raised.waiting.yours}}
- put to you by the Co-writer, waiting on your word: {{what}}
{{/raised.waiting.yours}}
What a person takes on is settled before the reply goes out: it stands, it is put back to them, or it is let go. See `TURN.md`, part 4.
