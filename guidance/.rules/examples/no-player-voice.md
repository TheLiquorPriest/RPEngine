---
description: Example. Not in force while it sits in `examples/`; copy it into `rules/` to switch it on. Flags a reply that played the player's character past what the player's setting for the understudy allows. A question is asked after the reply is written, so this rule cannot stop a reply; it tells the Author at its next turn. To stop one as it is written, use a pattern rule (`condition:`) instead. A reminder of what the skill `player-agency` says, so it goes when that skill goes.
title: A reply plays the player's character past their setting
agents: [author]
needs: skills/player-agency
scope: [reply]
question: Does this passage decide an action, a line of speech or a feeling for the player's character that the player did not write, and that the understudy was not allowed to play for them?
---
Your last reply played the player's character past what the player allowed. Your start names how far their understudy goes; within it, stay inside what the player wrote and plainly meant. Where it is off, describe how the world answers what the player wrote, and stop where the next word would be theirs.
