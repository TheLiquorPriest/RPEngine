---
description: While a fight is under way in the chat's world, puts the skill combat before the GM at the start of each of its runs, so that every round it rules is run by it. Its header says the fact; change it and the skill follows.
title: A fight is under way
agents: [gm]
needs: [skills/combat]
at: run-start
fact: fight.open > 0
skills: [combat]
---
A fight is under way. Rule it by the skill below.
