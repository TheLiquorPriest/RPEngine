---
description: Tells the session of a person or a group, when a scene opens with people its person carries something toward, to go over it before speaking. The definition's own part "What you carry" is the home of what is done; this only reminds, at the moment the scene opens. The header says the fact; change it and the reminder follows.
title: A scene opens with people you carry something toward
agents: [character, ensemble]
fact: scene.opened.carried > 0
at: run-start
repeat: once per turn
---
A scene has opened, and you are shown what you carry toward the people in it: {{scene.opened.carried.names}}. Go over it before you speak, as your instructions say under "What you carry".
