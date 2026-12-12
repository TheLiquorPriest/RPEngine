---
description: While a fight is under way in the chat's world, puts the skill combat before the GM, its second and the director with its referees at the start of each of their runs, so that every round they rule is run by it. Its header says the fact; change it and the skill follows.
title: A fight is under way
agents: [gm, co-gm, director]
needs: [skills/combat]
at: run-start
fact: fight.open > 0
skills: [combat]
---
A fight is under way. Rule it by the skill below.
