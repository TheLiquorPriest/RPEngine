---
description: Tells the keeper, as a stretch of its work starts, when someone on stage is cast as supporting and belongs to no group, so that no session plays them. One who is given a group, or cast otherwise, is no longer named. The header says whose casting counts; change it and the reminder follows.
title: A supporting character in no group
agents: [keeper]
needs: skills/casting
fact: cast.group.lacking(supporting) >= 1
at: run-start
repeat: once per turn
---
These characters on stage are cast as supporting and belong to no group: {{cast.group.lacking.names}}.
A supporting character is played by its group's session, so one in no group is played by nobody: nothing takes in what they perceive, and their record cannot be put in order. Give each a group as the skill `casting` says (`cast_update`, op `cast`, with `group`): the group of those already on the record who would know the same things, or a new one named for what its members share. One the story has come to follow is cast as a principal instead. Do it after this stretch's own work, and do not hold the turn for it.
